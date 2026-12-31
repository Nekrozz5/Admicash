'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { crearCola } = require('../../scripts/lib/vigilar-actividad');

test('D08 · agrupa avisos simultáneos y no pierde el que llega durante la subida', async () => {
    const espera = Promise.withResolvers();
    let llamadas = 0, activas = 0;
    const cola = crearCola({
        aviso: assert.fail,
        async ejecutar() {
            assert.equal(++activas, 1);
            if (++llamadas === 1) await espera.promise;
            activas--;
        }
    });
    const fin = cola.solicitar();
    cola.solicitar();
    cola.solicitar();
    assert.equal(llamadas, 1);
    espera.resolve();
    await fin;
    assert.equal(llamadas, 2);
    await cola.cerrar();
    await cola.solicitar();
    assert.equal(llamadas, 2);
});

test('D08 · un fallo previo al envío genera una alerta y un único reintento al minuto', async () => {
    let reintentar, intentos = 0;
    const avisos = [];
    const cola = crearCola({
        aviso: motivo => avisos.push(motivo),
        programar(fn, ms) {
            assert.equal(ms, 60_000);
            reintentar = fn;
            return 1;
        },
        ejecutar: async () => {
            if (++intentos <= 2) throw new Error('Sin conexión');
        }
    });
    await cola.solicitar();
    await cola.solicitar();
    assert.equal(intentos, 1);
    await reintentar();
    assert.deepEqual(avisos, ['reintento_programado', 'reintento_agotado']);
    await cola.solicitar();
    assert.equal(intentos, 3);
    await cola.cerrar();
});

test('D08 · un acuse dudoso bloquea nuevas subidas y exige conciliación', async () => {
    const avisos = [];
    let llamadas = 0;
    const cola = crearCola({
        aviso: m => avisos.push(m), programar: assert.fail,
        ejecutar: async () => {
            llamadas++;
            throw Object.assign(new Error('Sin acuse'), { incierto: true });
        }
    });
    await cola.solicitar();
    await cola.solicitar();
    assert.equal(llamadas, 1);
    assert.deepEqual(avisos, ['conciliar_subida']);
    await cola.cerrar();
});

test('D08 · una parada cancela el reintento pendiente', async () => {
    let cancelado;
    const cola = crearCola({
        aviso() {}, programar: () => 5, cancelar: id => { cancelado = id; },
        ejecutar: async () => { throw new Error('Temporal'); }
    });
    await cola.solicitar();
    await cola.cerrar();
    assert.equal(cancelado, 5);
});
