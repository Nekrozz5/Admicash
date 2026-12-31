'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, readdir, readFile, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { crearGuardia, iniciarAdmision, comprobarDiario } = require('../../scripts/lib/admision-ensayo');

const clave = 'd'.repeat(64);
const inicial = { acceso: ['a'.repeat(64), 'b'.repeat(64)], pagos: [[], []], inventario: 'c'.repeat(64) };
const orden = { tipo: 'cobro', negocio: 'A', centavos: 2600 };
const confirmacion = { ...orden, tipo: 'confirmar', clave };
const contraste = (inicio, origen = inicial) => ({ tipo: 'contraste', inicio, origen, replica: structuredClone(origen) });

async function carpeta(t) {
    const dir = await mkdtemp(join(tmpdir(), 'diario-'));
    t.after(() => rm(dir, { force: true, recursive: true }));
    return dir;
}

test('D08 · el observador exige un primer corte, vigila también durante la pausa y no revive', async t => {
    for (const fallo of ['reloj', 'edad', 'ventana']) {
        let ms = 0, desfase = 0;
        const g = crearGuardia(await carpeta(t), () => [ms, ms + desfase]);
        assert.equal(g.medir().disponible, false);
        assert.ok(g.procesar(contraste(ms)).disponible);
        ms = 1_499_999;
        assert.ok(g.medir().disponible && !g.medir().aviso);
        ms++;
        assert.ok(g.medir().aviso);
        if (fallo === 'ventana') {
            for (; ms < 1800000; ms += 90000) assert.ok(g.procesar(contraste(ms)).disponible);
            ms = 1800000;
        } else {
            assert.equal(g.procesar({ tipo: 'baja', negocio: 'A', acceso: clave }).disponible, false);
            if (fallo === 'reloj') desfase = 1001;
            else ms = 1_740_000;
        }
        assert.ok(g.medir().detenida);
        assert.throws(() => g.procesar(contraste(ms)), /suspendido/);
    }
});

test('D08 · un cobro incierto impide el reenvío, y una confirmación ajena o duplicada cierra', async t => {
    for (const fallo of ['reintento', 'importe', 'negocio', 'pendiente', 'duplicado', 'omitido']) {
        let ms = 200;
        const g = crearGuardia(await carpeta(t), () => [ms, ms]);
        g.procesar(contraste(ms));
        ms++;
        assert.equal(g.procesar(orden).disponible, false);
        let mensaje = orden;
        if (fallo === 'importe') mensaje = { ...confirmacion, centavos: 2599 };
        if (fallo === 'negocio') mensaje = { ...confirmacion, negocio: 'B' };
        if (fallo === 'pendiente') mensaje = contraste(ms);
        if (fallo === 'duplicado' || fallo === 'omitido') {
            assert.ok(g.procesar(confirmacion).disponible);
            if (fallo === 'duplicado') {
                g.procesar(orden);
                mensaje = confirmacion;
            } else mensaje = contraste(ms);
        }
        assert.throws(() => g.procesar(mensaje), /suspendido/);
        assert.ok(g.medir().detenida);
    }
});

test('D08 · revocación y cobro requieren coincidencia de los dos orígenes con el diario', async t => {
    for (const fallo of ['baja', 'vecino', 'replica', 'pago', 'antiguo', null]) {
        let ms = 100;
        const g = crearGuardia(await carpeta(t), () => [ms, ms]);
        g.procesar(contraste(ms));
        g.procesar(orden);
        g.procesar(confirmacion);
        ms += 10;
        g.procesar({ tipo: 'baja', negocio: 'A', acceso: clave });
        const datos = { ...inicial, acceso: [clave, inicial.acceso[1]], pagos: [[{ clave, centavos: 2600 }], []] };
        if (fallo === 'baja') datos.acceso = inicial.acceso;
        if (fallo === 'vecino') datos.acceso[1] = clave;
        if (fallo === 'pago') datos.pagos[0][0].centavos = 2599;
        const mensaje = contraste(fallo === 'antiguo' ? ms - 1 : ms, datos);
        if (fallo === 'replica') mensaje.replica.inventario = clave;
        if (fallo) assert.throws(() => g.procesar(mensaje), /suspendido/);
        else assert.ok(g.procesar(mensaje).disponible);
    }
});

test('D08 · retirar, inyectar o modificar una confirmación invalida la cadena y bloquea el siguiente cobro', async t => {
    for (const modo of ['retirar', 'alterar', 'agregar']) {
        const dir = await carpeta(t);
        const g = crearGuardia(dir);
        g.procesar(contraste(Date.now()));
        g.procesar(orden);
        const { cabeza } = g.procesar(confirmacion);
        comprobarDiario(dir, cabeza);
        assert.throws(() => crearGuardia(dir));
        if (modo === 'retirar') await rm(join(dir, '3.json'));
        if (modo === 'alterar') {
            const p = join(dir, '2.json');
            await writeFile(p, (await readFile(p, 'utf8')).replace('2600', '2500'));
        }
        if (modo === 'agregar') await writeFile(join(dir, '4.json'), '');
        assert.throws(() => comprobarDiario(dir, cabeza));
        assert.throws(() => g.procesar(orden), /suspendido/);
    }
});

test('D08 · una promoción no puede renovar el corte ni recuperar otro inventario', async t => {
    for (const caso of ['otra_cabeza', 'otro_inventario', 'cobro', 'caduca', 'correcta']) {
        let ms = 100;
        const g = crearGuardia(await carpeta(t), () => [ms, ms]);
        const { cabeza } = g.procesar(contraste(ms));
        if (caso === 'otra_cabeza') {
            assert.throws(() => g.procesar({ tipo: 'incidente', cabeza: { ...cabeza, hash: clave } }));
            continue;
        }
        assert.equal(g.procesar({ tipo: 'incidente', cabeza }).disponible, false);
        ms += caso === 'caduca' ? 1_740_000 : 10000;
        const referencia = structuredClone(inicial);
        if (caso === 'otro_inventario') referencia.inventario = clave;
        const mensaje = caso === 'cobro' ? orden : { tipo: 'recuperada', referencia };
        if (caso !== 'correcta') assert.throws(() => g.procesar(mensaje), /suspendido/);
        else {
            const s = g.procesar(mensaje);
            assert.equal(s.edadMs, 10000);
            assert.ok(s.disponible);
        }
    }
});

test('D08 · los 15 minutos del incidente incluyen la confirmación de ambas cajas', async t => {
    for (const caso of ['solo_promocion', 'solo_A', 'ambas', 'tarde']) {
        let ms = 0;
        const g = crearGuardia(await carpeta(t), () => [ms, ms]);
        const { cabeza } = g.procesar(contraste(ms));
        ms = 120000;
        g.procesar({ tipo: 'incidente', cabeza });
        ms += 450000;
        g.procesar({ tipo: 'recuperada', referencia: inicial });
        if (caso !== 'solo_promocion') {
            g.procesar(orden);
            g.procesar(confirmacion);
        }
        ms += 450000;
        if (caso === 'ambas') {
            g.procesar({ ...orden, negocio: 'B' });
            assert.equal(g.procesar({ ...confirmacion, negocio: 'B' }).recuperacionMs, 900000);
        }
        ms++;
        if (caso === 'tarde') assert.throws(() => g.procesar({ ...orden, negocio: 'B' }), /suspendido/);
        assert.equal(g.medir().disponible, caso === 'ambas');
    }
});

test('D08 · no rejuvenecer el corte si la persistencia del relevo cruza la parada preventiva', async t => {
    let ms = 100, lecturas = 0;
    const g = crearGuardia(await carpeta(t), () => {
        if (ms === 289999 && ++lecturas === 3) ms = 290100;
        return [ms, ms];
    }, 5);
    g.procesar(contraste(ms));
    ms = 289999;
    assert.throws(() => g.procesar(contraste(ms)), /suspendido/);
    assert.ok(g.medir().detenida);
});

test('D08 · proceso independiente, sin segundo envío tras respuesta incierta o cierre', async t => {
    const dir = await carpeta(t);
    const guardia = iniciarAdmision(dir);
    t.after(guardia.cerrar);
    assert.equal((await guardia.estado()).disponible, false);
    await guardia.contrastar(Date.now(), inicial, inicial);
    let envios = 0;
    await assert.rejects(guardia.ejecutar(orden, () => {
        envios++;
        throw new Error('respuesta perdida');
    }), /perdida/);
    const s = await guardia.estado();
    assert.equal(s.disponible, false);
    await assert.rejects(guardia.ejecutar(orden, () => envios++), /no disponible/);
    guardia.cerrar();
    await assert.rejects(guardia.ejecutar(orden, () => envios++), /suspendido/);
    assert.equal(envios, 1);
    assert.equal((await readdir(dir)).length, 2);
    comprobarDiario(dir, s.cabeza);
});

test('D08 · un observador bloqueado pero vivo impide el cobro al pasar dos segundos', {
    skip: process.platform !== 'linux', timeout: 10000
}, async t => {
    const procesos = require('node:child_process');
    const lanzar = procesos.fork;
    let hijo;
    t.mock.method(procesos, 'fork', (...args) => {
        hijo = lanzar(...args);
        return hijo;
    });
    const nombre = require.resolve('../../scripts/lib/admision-ensayo');
    const anterior = require.cache[nombre];
    delete require.cache[nombre];
    t.after(() => { require.cache[nombre] = anterior; });
    const g = require(nombre).iniciarAdmision(await carpeta(t));
    t.after(g.cerrar);
    await g.estado();
    assert.ok((await g.contrastar(Date.now(), inicial, inicial)).disponible);
    assert.ok(hijo.kill('SIGSTOP'));
    let envios = 0;
    const inicio = performance.now();
    await assert.rejects(g.ejecutar(orden, () => envios++), /no disponible/);
    assert.ok(performance.now() - inicio >= 1990);
    assert.equal(envios, 0);
});
