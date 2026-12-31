'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { consultar, registrar, conector } = require('../../deploy/panel/medir-jornada.cjs');

const dia = '2024-12-31';
const paso = 300_000;
const apertura = Date.parse(dia + 'T04:00:00Z');
const cierre = apertura + 86_400_000;

function muestra(hora, edadSegundos = 540) {
    return { observado: new Date(hora).toISOString(), edadSegundos, limiteSegundos: 1800,
        resultado: edadSegundos > 1800 ? 'fuera_de_objetivo' : 'muestra_en_objetivo' };
}

function laboratorio(t) {
    const raiz = mkdtempSync(join(tmpdir(), 'd08-jornada-'));
    t.after(() => rmSync(raiz, { recursive: true, force: true }));
    const archivo = join(raiz, 'd08-jornadas', dia + '.json');
    const avisos = [];
    let reloj = apertura - 2 * paso;
    const opciones = {
        raiz, ahora: () => reloj, dormir: async ms => { reloj += ms; },
        leer: () => muestra(reloj += 730), informar: aviso => avisos.push(aviso)
    };
    return { archivo, avisos, opciones, avanzar: ms => { reloj += ms; } };
}

test('D08 · una jornada toma 290 observaciones reales en sus horarios y se detiene al cambiar el año', async t => {
    const { opciones, archivo, avisos } = laboratorio(t);
    const resumen = await registrar(dia, opciones);
    assert.equal(resumen.resultado, 'serie_en_objetivo');
    assert.equal(resumen.autoriza_operar, false);
    assert.equal(resumen.muestras, 290);
    assert.equal(resumen.omitidas, 0);
    assert.equal(resumen.errores, 0);
    assert.equal(resumen.mayorHuecoMs, 0);
    const { registros } = JSON.parse(readFileSync(archivo));
    assert.equal(registros[0].muestra.observado, '2024-12-31T03:55:00.730Z');
    assert.equal(registros.at(-1).muestra.observado, '2025-01-01T04:00:00.730Z');
    assert.equal(statSync(archivo).mode & 0o777, 0o600);
    assert.equal(statSync(join(archivo, '..')).mode & 0o777, 0o700);
    assert.equal(avisos.length, 290);
    assert.deepEqual(await registrar(dia, { ...opciones, leer: () => assert.fail() }), resumen);
});

test('D08 · una interrupción deja el último registro completo, sin repetir consultas ni inventar lecturas', async t => {
    const { opciones, avanzar, archivo } = laboratorio(t);
    await assert.rejects(registrar(dia, { ...opciones, informar({ indice }) {
        if (indice === 3) throw new Error('interrupción');
    } }), /interrupción/);
    const previo = JSON.parse(readFileSync(archivo)).registros;
    assert.equal(previo.length, 4);
    avanzar(12 * paso);
    const resumen = await registrar(dia, opciones);
    assert.equal(resumen.resultado, 'sin_cobertura');
    assert.equal(resumen.omitidas, 11);
    assert.ok(resumen.mayorHuecoMs > 0);
    const registros = JSON.parse(readFileSync(archivo)).registros;
    assert.deepEqual(registros.slice(0, 4), previo);
    assert.equal(registros[4].indice, 15);
});

test('D08 · un fallo de lectura queda registrado sin guardar la respuesta de AWS ni aprobar por omisión', async t => {
    const { opciones, archivo } = laboratorio(t);
    let llamadas = 0;
    const resumen = await registrar(dia, { ...opciones, leer() {
        const dato = opciones.leer();
        return ++llamadas === 6 ? { ...dato, instancias: [{ privado: true }] } : dato;
    } });
    assert.equal(resumen.resultado, 'sin_medida');
    assert.equal(resumen.errores, 1);
    assert.equal(resumen.muestras, 289);
    assert.doesNotMatch(readFileSync(archivo, 'utf8'), /privado|instancias/);
    assert.equal(JSON.parse(readFileSync(archivo)).registros[5].muestra, null);
});

test('D08 · dos errores seguidos detienen las lecturas y un registro corrupto bloquea la reanudación', async t => {
    const { opciones, archivo } = laboratorio(t);
    const resumen = await registrar(dia, { ...opciones, leer: () => null });
    assert.equal(resumen.errores, 2);
    assert.equal(resumen.omitidas, 288);
    const datos = JSON.parse(readFileSync(archivo));
    datos.registros[1].indice = 0;
    writeFileSync(archivo, JSON.stringify(datos));
    await assert.rejects(registrar(dia, opciones), /inválido/);
});

test('D08 · conserva una lectura vencida aunque el subproceso termine con error', async t => {
    const { opciones } = laboratorio(t);
    const vencida = muestra(apertura, 1801);
    assert.deepEqual(consultar((cmd, args) => {
        assert.equal(cmd, 'bash');
        assert.deepEqual(args, ['deploy/aws-dev.sh', 'panel', 'recuperabilidad']);
        return { status: 1, stdout: JSON.stringify(vencida) };
    }), vencida);
    for (const r of [{ status: 0, stdout: JSON.stringify(vencida) }, { status: 1, stdout: '' },
        { status: 1, error: new Error(), stdout: JSON.stringify(vencida) }]) {
        assert.equal(consultar(() => r), null);
    }
    const resumen = await registrar(dia, { ...opciones, leer: () => muestra(opciones.ahora(), 1801) });
    assert.equal(resumen.resultado, 'fuera_de_objetivo');
    assert.equal(resumen.fueraDeObjetivo, 289);
    assert.equal(resumen.errores, 0);
});

test('D08 · no abre archivos ajenos ni consulta fuera del plazo', async t => {
    const { opciones, avanzar, archivo } = laboratorio(t);
    const sinConsulta = { ...opciones, leer: () => assert.fail() };
    for (const fecha of ['2025-02-30', '../2024-12-31', '2034-01-01']) {
        await assert.rejects(registrar(fecha, sinConsulta), /Fecha/);
    }
    avanzar(cierre - opciones.ahora() + paso);
    assert.equal((await registrar(dia, sinConsulta)).resultado, 'sin_cobertura');
    symlinkSync(join(opciones.raiz, 'ajeno'), archivo);
    await assert.rejects(registrar(dia, sinConsulta), /inseguro/);
});

function lectura(indice, hora) {
    return { indice, id: 'programa-cajas-dev-db', estado: 'available', dias: 7,
        observado: new Date(hora).toISOString(), punto: new Date(hora - 400_000).toISOString() };
}

test('D08 · 25 bloques del conector admiten un máximo de 290 reservas, incluida la última medianoche', t => {
    const { opciones, archivo, avanzar } = laboratorio(t);
    const operar = (modo, dato) => conector(modo, dia, dato, opciones);
    assert.throws(() => operar('--reservar'), /Fuera/);
    avanzar(paso + 2500);
    let total = 0;
    for (let bloque = 0; bloque < 25; bloque++) {
        for (let posicion = 0; posicion < (bloque === 24 ? 2 : 12); posicion++) {
            const { indice } = operar('--reservar');
            assert.equal(indice, total++);
            assert.throws(() => operar('--reservar'), /ya reservado/);
            avanzar(300);
            const dato = lectura(indice, opciones.ahora());
            assert.equal(operar('--registrar', dato).resultado, 'muestra_en_objetivo');
            assert.throws(() => operar('--registrar', dato), /Sin reserva/);
            avanzar(paso - 300);
        }
    }
    assert.throws(() => operar('--reservar'), /Fuera/);
    const resumen = operar('--resumen');
    assert.equal(resumen.resultado, 'serie_en_objetivo');
    assert.equal(resumen.autoriza_operar, false);
    assert.equal(resumen.muestras, 290);
    assert.equal(resumen.errores + resumen.omitidas, 0);
    assert.doesNotMatch(readFileSync(archivo, 'utf8'), /programa-cajas|available|punto/);
});

test('D08 · el conector conserva la interrupción y rechaza mezclar modos o destinos', async t => {
    const { opciones, avanzar } = laboratorio(t);
    const operar = (modo, dato) => conector(modo, dia, dato, opciones);
    avanzar(paso);
    assert.throws(() => operar('--registrar', lectura(0, opciones.ahora())), /Sin reserva/);
    operar('--reservar');
    await assert.rejects(registrar(dia, opciones), /otro método/);
    const dato = lectura(0, opciones.ahora());
    for (const cambio of [{ indice: 1 }, { id: 'otra' }, { confidencial: 'privado' },
        { observado: new Date(opciones.ahora() - 1).toISOString() }, { estado: 'stopped' }]) {
        assert.throws(() => operar('--registrar', { ...dato, ...cambio }));
    }
    avanzar(paso);
    assert.throws(() => operar('--registrar', dato), /Sin reserva/);
    assert.equal(operar('--reservar').indice, 1);
    assert.equal(operar('--registrar', { ...lectura(1, apertura),
        punto: new Date(apertura - 1800001).toISOString() }).resultado, 'fuera_de_objetivo');
    const resumen = operar('--resumen');
    assert.equal(resumen.errores, 1);
    assert.equal(resumen.omitidas, 288);
    assert.equal(resumen.resultado, 'fuera_de_objetivo');
});

test('D08 · WSL y el conector comparten una sola reserva por intervalo durante la jornada', t => {
    const { opciones, avanzar, archivo } = laboratorio(t);
    let consultas = 0;
    const operar = (modo, entrada) => conector(modo, dia, entrada, { ...opciones, leer() {
        consultas++;
        assert.equal(JSON.parse(readFileSync(archivo)).registros.at(-1).muestra, null);
        return consultar((cmd, args, opts) => {
            assert.equal(opts.env.AWS_MAX_ATTEMPTS, '1');
            assert.deepEqual(args, ['deploy/aws-dev.sh', 'panel', 'recuperabilidad']);
            return { status: 0, stdout: JSON.stringify(muestra(opciones.ahora(), 400)) };
        });
    } });
    assert.throws(() => operar('--intervalo'), /Fuera/);
    avanzar(paso);
    for (let indice = 0; indice < 290; indice++) {
        if (indice % 2 === 0) {
            assert.equal(operar('--intervalo').indice, indice);
            assert.throws(() => operar('--reservar'), /ya reservado/);
        } else {
            assert.equal(operar('--reservar').indice, indice);
            assert.throws(() => operar('--intervalo'), /ya reservado/);
            assert.equal(operar('--registrar', lectura(indice, opciones.ahora())).indice, indice);
        }
        assert.throws(() => operar('--intervalo'), /ya reservado/);
        avanzar(paso);
    }
    assert.throws(() => operar('--intervalo'), /Fuera/);
    assert.equal(consultas, 145);
    const resumen = operar('--resumen');
    assert.equal(resumen.muestras, 290);
    assert.equal(resumen.resultado, 'serie_en_objetivo');
    assert.equal(resumen.autoriza_operar, false);
});

test('D08 · WSL no reintenta errores ni registra una muestra que llega tarde o contiene datos extra', t => {
    const { opciones, avanzar, archivo } = laboratorio(t);
    const intervalo = leer => conector('--intervalo', dia, null, { ...opciones, leer });
    avanzar(paso);
    for (const fallo of [() => null, () => { throw new Error('desconexión'); },
        () => ({ ...muestra(opciones.ahora()), privado: 'no registrar' })]) {
        assert.throws(() => intervalo(fallo));
        assert.throws(() => intervalo(() => assert.fail()), /ya reservado/);
        avanzar(paso);
    }
    assert.throws(() => intervalo(() => { avanzar(paso); return muestra(opciones.ahora()); }));
    const r = intervalo(() => muestra(opciones.ahora(), 1810));
    assert.equal(r.resultado, 'fuera_de_objetivo');
    const resumen = conector('--resumen', dia, null, opciones);
    assert.equal(resumen.errores, 4);
    assert.equal(resumen.muestras, 1);
    assert.doesNotMatch(readFileSync(archivo, 'utf8'), /privado|no registrar|desconexión/);
});
