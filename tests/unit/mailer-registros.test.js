const assert = require('node:assert/strict');
const { test } = require('node:test');
const repo = require('../../server/repositories/notificaciones.repo');

test('verificación y prueba no escriben el destinatario ni la respuesta SMTP en los registros', async (t) => {
    t.mock.method(repo, 'obtenerConfiguracionSmtp', async () => null);
    t.mock.method(repo, 'listarCorreosNotificacionVerificados', async () => []);
    const mailer = require('../../server/lib/mailer');
    t.after(() => mailer.configurarTransporterPrueba());
    const registros = [];
    for (const nivel of ['log', 'error', 'warn']) {
        t.mock.method(console, nivel, (...partes) => registros.push(partes.join(' ')));
    }

    const email = 'destino@example.test';
    const messageId = 'referencia-smtp\r\notra línea';
    const entregas = [];
    mailer.configurarTransporterPrueba({
        async sendMail({ to }) {
            entregas.push(to);
            return { messageId };
        }
    });
    const verificar = () => mailer.enviarCodigoVerificacionEmail({ email, codigo: '123456', nombreNegocio: 'Demo' });
    const probar = () => mailer.enviarEmailPrueba(email);
    for (const enviar of [verificar, probar]) {
        const resultado = await enviar();
        assert.equal(resultado.enviado, true);
        assert.equal(resultado.messageId, messageId);
    }
    assert.deepEqual(entregas, [email, email]);

    mailer.configurarTransporterPrueba({ async sendMail() { throw new Error(messageId); } });
    for (const enviar of [verificar, probar]) {
        assert.deepEqual(await enviar(), { enviado: false, error: messageId });
    }
    assert.equal(registros.length, 4);
    for (const linea of registros) {
        assert.doesNotMatch(linea, /example\.test|referencia-smtp|[\r\n]/);
    }
});
