const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { cambioValido, consultaValida, resumen, resolverCambio } = require('../../server/domain/vigencia-manual');

const consulta = { csrf: 'ensayo', tenantId: randomUUID() };
const peticion = (tipo, revisionEsperada, extra) => ({
    ...consulta, tipo, revisionEsperada, operacionId: randomUUID(), ...extra
});
const hoy = '2028-01-31';

function cambiar(actual, tipo, extra, fecha = hoy) {
    const datos = peticion(tipo, actual?.revision ?? 0, extra);
    assert.equal(cambioValido(datos), true);
    const r = resolverCambio(actual, datos, fecha);
    assert.equal(r.repetida, false);
    assert.equal(r.estado.revision, datos.revisionEsperada + 1);
    return r.estado;
}

test('Solo admite una fecha civil real y operaciones cerradas sin permisos ni estado aportados', () => {
    assert.ok(consultaValida(consulta));
    assert.ok(!consultaValida({ ...consulta, historial: true }));
    const datos = peticion('fijar_fecha', 0, { venceEl: '2028-02-29' });
    assert.ok(cambioValido(datos));
    for (const venceEl of ['2027-02-29', '2028-02-30', '2028-2-01', '2028-02-01T00:00Z', null, 0]) {
        assert.ok(!cambioValido({ ...datos, venceEl }));
    }
    for (const extra of [{ tenantId: 'otro' }, { operacionId: '' }, { revisionEsperada: -1 },
        { revisionEsperada: '0' }, { revisionEsperada: 1.5 }, { revisionEsperada: 2147483647 },
        { csrf: null }, { suspendida: false }, { estado: 'activo' }, { permisos: [] }, { meses: 2 },
        { venceEl: hoy }, { tipo: 'alta' }, { tipo: 'conceder_prueba' }, { tipo: 'cancelar' }]) {
        assert.ok(!cambioValido(peticion('renovar', 0, extra)));
    }
    assert.ok(!cambioValido(peticion('fijar_fecha', 0)));
    assert.ok(!cambioValido(null));
});

test('La fecha avisa al empezar el día y solo una suspensión expresa impide abrir', () => {
    assert.deepEqual(resumen(null, hoy), { hoy, venceEl: null, vencida: false, suspendida: false, revision: 0 });
    const a = cambiar(null, 'fijar_fecha', { venceEl: hoy });
    assert.equal(resumen(a, '2028-01-30').vencida, false);
    assert.equal(resumen(a, hoy).vencida, true);
    assert.equal(resumen(a, '2028-12-31').suspendida, false);
    const suspendida = cambiar(a, 'suspender');
    assert.equal(suspendida.venceEl, hoy);
    assert.equal(suspendida.suspendida, true);
    assert.equal(resumen(null, hoy).suspendida, false);
    const renovada = cambiar(suspendida, 'renovar');
    assert.equal(renovada.venceEl, '2028-02-29');
    assert.equal(renovada.suspendida, true);
    const fijada = cambiar(renovada, 'fijar_fecha', { venceEl: '2027-12-01' });
    assert.equal(fijada.suspendida, true);
    const activa = cambiar(fijada, 'reactivar');
    assert.equal(activa.venceEl, fijada.venceEl);
    assert.equal(activa.suspendida, false);
    assert.equal(resolverCambio(activa, peticion('reactivar', 5), hoy), null);
});

test('Renovar conserva el ancla de fin de mes y parte de hoy si falta la fecha o ya venció', () => {
    const suspendida = cambiar(null, 'suspender');
    assert.equal(suspendida.venceEl, null);
    assert.equal(resolverCambio(suspendida, peticion('suspender', 1), hoy), null);
    const febrero = cambiar(suspendida, 'renovar');
    assert.equal(febrero.venceEl, '2028-02-29');
    assert.equal(cambiar(febrero, 'renovar').venceEl, '2028-03-31');
    const vencida = cambiar(null, 'fijar_fecha', { venceEl: '2025-05-08' });
    assert.equal(cambiar(vencida, 'renovar', {}, '2026-12-31').venceEl, '2027-01-31');
    const limite = cambiar(null, 'fijar_fecha', { venceEl: '9999-12-31' });
    assert.equal(resolverCambio(limite, peticion('renovar', 1), hoy), null);
});

test('Un reintento idéntico recupera la revisión original y los conflictos no avanzan el mes', () => {
    const solicitud = peticion('renovar', 0);
    const { estado } = resolverCambio(null, solicitud, hoy);
    assert.deepEqual(resolverCambio(estado, solicitud, '2028-05-01'), { repetida: true, estado });
    assert.equal(resolverCambio(estado, peticion('renovar', 0), hoy), null);
    assert.equal(resolverCambio(estado, { ...solicitud, tipo: 'suspender' }, hoy), null);
    assert.equal(resolverCambio(estado, { ...solicitud, revisionEsperada: 1 }, hoy), null);
    const fijar = peticion('fijar_fecha', 1, { venceEl: hoy });
    const siguiente = resolverCambio(estado, fijar, hoy).estado;
    assert.equal(resolverCambio(siguiente, { ...fijar, venceEl: '2028-03-30' }, hoy), null);
    assert.equal(resolverCambio(siguiente, solicitud, hoy), null);
});
