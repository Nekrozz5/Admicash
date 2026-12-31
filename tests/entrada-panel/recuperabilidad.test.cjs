'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { medir, proponer, evaluarSerie } = require('../../deploy/panel/recuperabilidad.cjs');
const ahora = Date.parse('2026-12-28T23:16:44.156Z');
const base = { id: 'programa-cajas-dev-db', estado: 'available', dias: 7, punto: '2026-12-28T23:11:44.156+00:00' };

test('D08 mide hasta el milisegundo y distingue una sola lectura de una garantía continua', () => {
    assert.equal(medir([base], ahora).limiteSegundos, 1800);
    assert.equal(medir([base], ahora + 1_500_000).resultado, 'muestra_en_objetivo');
    assert.equal(medir([base], ahora + 1_500_001).resultado, 'fuera_de_objetivo');
    assert.equal(medir([base], ahora, 5).resultado, 'muestra_en_objetivo');
    assert.equal(medir([base], ahora + 1, 5).resultado, 'fuera_de_objetivo');
    assert.throws(() => medir([base], ahora, 60));
    const pasada = medir([{ ...base, punto: '2026-12-28T23:08:02Z' }], ahora);
    assert.equal(pasada.edadSegundos, 522.156);
    assert.equal(pasada.resultado, 'muestra_en_objetivo');
});

test('D08 · el punto válido más reciente tiene prioridad sobre el cierre de ayer', () => {
    const incidente = '2026-12-30T22:00:00Z';
    const contexto = { negocio: 'cafe', incidente };
    const cierre = { negocio: 'cafe', corte: '2026-12-30T03:59:00Z' };
    const reciente = { negocio: 'cafe', corte: '2026-12-30T21:52:00Z' };
    const normal = proponer({ ...contexto, reciente, cierre });
    assert.equal(normal.resultado, 'punto_reciente');
    assert.equal(normal.edadSegundos, 480);
    assert.equal(normal.autoriza_operar, false);
    const antiguo = proponer({ ...contexto, reciente: { ...reciente, corte: '2026-12-30T20:00:00Z' }, cierre });
    assert.equal(antiguo.resultado, 'punto_fuera_de_objetivo');
    assert.equal(antiguo.edadSegundos, 7200);
    const emergencia = proponer({ ...contexto, reciente: null, cierre });
    assert.equal(emergencia.resultado, 'cierre_de_emergencia');
    assert.equal(emergencia.edadSegundos, 64860);
    assert.equal(emergencia.autoriza_operar, false);
    assert.equal(proponer({ ...contexto, reciente: null, cierre: null }).resultado, 'sin_propuesta');
    for (const mal of [{ negocio: 'otro' }, { corte: '2026-12-30T04:00:00Z' },
        { corte: '2026-12-29T03:59:59Z' }, { corte: '2026-12-30T23:00:00Z' }]) {
        assert.equal(proponer({ ...contexto, reciente: null, cierre: { ...cierre, ...mal } }).resultado, 'sin_propuesta');
    }
    for (const dato of [undefined, { ...reciente, negocio: 'otro' }, { ...reciente, corte: 'inválido' }]) {
        assert.equal(proponer({ ...contexto, reciente: dato, cierre }).resultado, 'sin_propuesta');
    }
});

test('D08 rechaza datos ausentes, de otro destino, imposibles o sin zona', () => {
    for (const cambio of [{ id: 'otra' }, { estado: 'stopped' }, { dias: 0 }, { punto: null },
        { punto: '2026-12-29T00:01:00Z' }, { punto: '2026-11-31T20:01:00Z' }, { punto: '2026-12-28T23:16:44' }]) {
        assert.equal(medir([{ ...base, ...cambio }], ahora).resultado, 'sin_medida');
    }
    for (const entrada of [null, [], [base, base], [null]]) {
        assert.equal(medir(entrada, ahora).resultado, 'sin_medida');
    }
});

test('D08 · la CLI conserva el perfil estricto y la salida de emergencia exige revisión', () => {
    const ejecutar = (modo, datos) => spawnSync(process.execPath,
        [require.resolve('../../deploy/panel/recuperabilidad.cjs'), modo],
        { input: JSON.stringify(datos), encoding: 'utf8', env: {}, timeout: 5000 });
    const datos = [{ ...base, punto: new Date(Date.now() - 550000).toISOString() }];
    const estricto = ejecutar('--cinco-minutos', datos);
    assert.equal(estricto.status, 1);
    assert.equal(JSON.parse(estricto.stdout).limiteSegundos, 300);
    assert.equal(ejecutar('--desconocido', datos).status, 1);
    const incidente = '2027-01-01T04:03:00Z';
    const negocio = 'privado';
    const cierre = { negocio, corte: '2027-01-01T03:59:00Z' };
    const r = ejecutar('--proponer', { incidente, negocio, reciente: null, cierre });
    assert.equal(r.status, 1);
    assert.equal(JSON.parse(r.stdout).resultado, 'cierre_de_emergencia');
    assert.ok(!r.stdout.includes(negocio));
});

test('El monitor devuelve un código de fallo sin imprimir la entrada privada', () => {
    const ejecutar = input => spawnSync(process.execPath, [require.resolve('../../deploy/panel/recuperabilidad.cjs')],
        { input, encoding: 'utf8', env: {}, timeout: 5000 });
    for (const input of ['', 'documento incompleto', JSON.stringify([base, base])]) {
        const r = ejecutar(input);
        assert.equal(r.status, 1);
        assert.deepEqual(JSON.parse(r.stdout), { resultado: 'sin_medida', limiteSegundos: 1800 });
    }
    for (const segundos of [0, 400, 1900]) {
        const punto = new Date(Date.now() - segundos * 1000).toISOString();
        const r = ejecutar(JSON.stringify([{ ...base, punto }]));
        assert.equal(r.status, segundos > 1800 ? 1 : 0);
        assert.equal(JSON.parse(r.stdout).resultado, segundos > 1800 ? 'fuera_de_objetivo' : 'muestra_en_objetivo');
        assert.ok(!r.stdout.includes(base.id));
    }
});

const hora = ms => new Date(Date.parse('2025-01-01T04:00:00Z') + ms).toISOString();
const muestra = (ms, punto) => ({ observado: hora(ms), instancias: [{ ...base, punto: hora(punto) }] });
const serie = {
    apertura: hora(0), cierre: hora(3_600_000),
    muestras: [muestra(0, 0), muestra(1_800_000, 1_800_000), muestra(3_600_000, 3_600_000)]
};

test('D08 · la última lectura buena no rellena un hueco antes del relevo', () => {
    const completa = evaluarSerie(serie);
    assert.equal(completa.resultado, 'serie_en_objetivo');
    assert.equal(completa.mayorEdadHastaRelevoMs, 1_800_000);
    assert.equal(completa.autoriza_operar, false);
    const hueco = evaluarSerie({ ...serie, muestras: [
        muestra(0, -1), muestra(1_800_000, 1_800_000), muestra(3_600_000, 3_600_000)
    ] });
    assert.equal(hueco.resultado, 'sin_cobertura');
    assert.equal(hueco.mayorHuecoMs, 1);
    assert.equal(hueco.fueraDeObjetivo, 0);
    const tardia = evaluarSerie({ ...serie, muestras: [muestra(0, -1_800_001), ...serie.muestras.slice(1)] });
    assert.equal(tardia.resultado, 'fuera_de_objetivo');
    assert.equal(tardia.fueraDeObjetivo, 1);
});

test('D08 · exige ambos extremos y admite una jornada que cruza medianoche', () => {
    for (const muestras of [[], serie.muestras.slice(1), serie.muestras.slice(0, 2), [muestra(1, 1)]]) {
        assert.equal(evaluarSerie({ ...serie, muestras }).resultado, 'sin_cobertura');
    }
    const muestras = Array.from({ length: 97 }, (_, i) => muestra(i * 900_000, i * 900_000 - 120_000));
    const jornada = { apertura: hora(1), cierre: hora(86_400_000 - 1), muestras };
    assert.equal(evaluarSerie(jornada).resultado, 'serie_en_objetivo');
    assert.equal(evaluarSerie({ ...jornada, cierre: hora(86_400_001) }).resultado, 'sin_cobertura');
    assert.equal(evaluarSerie({ ...serie, muestras: [muestra(0, 0), muestra(1_800_000, 0),
        muestra(3_600_000, 3_600_000)] }).mayorHuecoMs, 1_800_000);
});

test('D08 · rechaza horas ambiguas, lecturas inválidas, puntos regresivos y duplicados', () => {
    const uno = muestra(0, 0);
    for (const datos of [null, {}, { ...serie, cierre: serie.apertura }, { ...serie, muestras: null },
        { ...serie, apertura: '2025-01-01T00:00:00' }, { ...serie, muestras: [uno, null] },
        { ...serie, muestras: [uno, uno] }, { ...serie, muestras: [uno, muestra(1, -1)] },
        { ...serie, muestras: [uno, muestra(-1, -1)] }, { ...serie, muestras: [muestra(0, 1)] },
        { ...serie, muestras: [{ ...uno, instancias: [{ ...base, id: 'otra', punto: hora(0) }] }] },
        { ...serie, muestras: [{ ...uno, observado: '2025-01-01T04:00:00.000001Z' }] },
        { ...serie, muestras: [{ ...uno, observado: '2999-01-01T00:00:00Z' }] }]) {
        assert.equal(evaluarSerie(datos).resultado, 'sin_medida');
    }
});

test('D08 · la CLI de series devuelve solo cifras y falla si falta la apertura', () => {
    for (const datos of [serie, { ...serie, muestras: serie.muestras.slice(1) }]) {
        const r = spawnSync(process.execPath, [require.resolve('../../deploy/panel/recuperabilidad.cjs'), '--serie'],
            { input: JSON.stringify(datos), encoding: 'utf8', env: {}, timeout: 5000 });
        assert.equal(r.status, datos === serie ? 0 : 1);
        assert.equal(JSON.parse(r.stdout).autoriza_operar, false);
        assert.ok(!r.stdout.includes(base.id));
    }
});

test('D08 · reutiliza las medidas del monitor sin mezclar perfiles ni aceptar edades alteradas', () => {
    const muestras = serie.muestras.map(m => medir(m.instancias, Date.parse(m.observado)));
    assert.deepEqual(evaluarSerie({ ...serie, muestras }), evaluarSerie(serie));
    const vencida = medir(muestra(0, -1_800_001).instancias, Date.parse(hora(0)));
    assert.equal(evaluarSerie({ ...serie, muestras: [vencida, ...muestras.slice(1)] }).resultado, 'fuera_de_objetivo');
    for (const cambio of [{ limiteSegundos: 300 }, { edadSegundos: -1 }, { edadSegundos: 1801 },
        { edadSegundos: 0.0001 }, { resultado: 'sin_medida' }, { instancias: null }, { edadSegundos: '0' }]) {
        const alteradas = [{ ...muestras[0], ...cambio }, ...muestras.slice(1)];
        assert.equal(evaluarSerie({ ...serie, muestras: alteradas }).resultado, 'sin_medida');
    }
});

test('D08 · la jornada completa va de medianoche a medianoche de La Paz aunque cambie el año', () => {
    const ejecutar = datos => {
        const r = spawnSync(process.execPath, [require.resolve('../../deploy/panel/recuperabilidad.cjs'), '--jornada'],
            { input: JSON.stringify(datos), encoding: 'utf8', env: {}, timeout: 5000 });
        return { codigo: r.status, ...JSON.parse(r.stdout) };
    };
    const dia = '2024-12-31';
    const muestras = Array.from({ length: 97 }, (_, i) => muestra((i - 96) * 900_000, (i - 96) * 900_000 - 300_000));
    const completa = ejecutar({ dia, muestras });
    assert.equal(completa.codigo, 0);
    assert.equal(completa.apertura, '2024-12-31T04:00:00.000Z');
    assert.equal(completa.cierre, '2025-01-01T04:00:00.000Z');
    assert.equal(completa.autoriza_operar, false);
    for (const tramo of [muestras.slice(1), muestras.slice(0, -1), muestras.slice(32, 90)]) {
        assert.equal(ejecutar({ dia, muestras: tramo }).resultado, 'sin_cobertura');
    }
    for (const mal of [{ dia: '2025-02-29' }, { dia: '31/12/2024' }, { cierre: hora(0) }]) {
        assert.equal(ejecutar({ dia, muestras, ...mal }).resultado, 'sin_medida');
    }
});
