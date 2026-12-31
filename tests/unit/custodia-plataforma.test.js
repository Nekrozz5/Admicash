const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID, generateKeyPairSync } = require('node:crypto');
const { firmar } = require('../../scripts/firmar-custodia');
const { PLAZO_MS, publica, verificar, solicitudValida } = require('../../scripts/lib/autorizacion-custodia');
const { nuevoEvento } = require('../../server/repositories/auditoria-plataforma.repo');
const { resumenEvento } = require('../../server/domain/plataforma');

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const privada = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
const clave = publica(publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));

function entrada() {
    const destino = { titular: randomUUID(), bloqueo: randomUUID(), base: 'control', origen: 'https://panel.ejemplo.test' };
    const solicitud = { ...destino, reto: randomBytes(32).toString('hex'), vence: Date.now() + PLAZO_MS };
    return { solicitud, destino, privada };
}

test('PANEL-001 · autorización vinculada al incidente, destino, autenticador y ocho reservas', () => {
    const datos = entrada();
    const a = firmar(datos);
    assert.ok(verificar(a, clave, Date.now()));
    assert.equal(new Set(a.reservas).size, 8);
    assert.ok(!JSON.stringify(a).includes(privada));
    const otra = firmar(datos);
    for (const campo of ['semilla', 'reservas', 'firma']) {
        assert.equal(verificar({ ...a, [campo]: otra[campo] }, clave, Date.now()), false);
    }
    for (const [k, v] of Object.entries({ ...entrada().solicitud, origen: 'https://panel.b.test',
        base: 'otro', vence: a.solicitud.vence - 5 })) {
        assert.equal(verificar({ ...a, solicitud: { ...a.solicitud, [k]: v } }, clave, Date.now()), false);
    }
    assert.equal(verificar(a, generateKeyPairSync('ed25519').publicKey, Date.now()), false);
    assert.equal(verificar({ ...a, privada }, clave, Date.now()), false);
});

test('PANEL-001 · vence en el límite y exige contraste independiente del destino', () => {
    const datos = entrada();
    const s = datos.solicitud;
    assert.ok(solicitudValida(s, s.vence - 1));
    assert.ok(!solicitudValida(s, s.vence));
    assert.ok(!solicitudValida(s, s.vence - PLAZO_MS - 1));
    assert.equal(firmar({ ...datos, destino: { ...datos.destino, bloqueo: randomUUID() } }), false);
    assert.equal(firmar({ ...datos, solicitud: { ...s, origen: 'http://panel.ejemplo.test' } }), false);
    assert.throws(() => publica(privada));
});

test('PANEL-002 · auditoría de custodia legible sin ampliar el catálogo del escritor web', () => {
    for (const operacion of ['custodia.solicitar', 'custodia.confirmar']) {
        const visible = resumenEvento({ instante: new Date(), operacion, motivo: 'custodia', password: 'omitido' });
        assert.equal(visible.operacion, operacion);
        assert.equal(visible.motivo, 'custodia');
        assert.ok(!Object.hasOwn(visible, 'password'));
        assert.throws(() => nuevoEvento(operacion));
    }
});
