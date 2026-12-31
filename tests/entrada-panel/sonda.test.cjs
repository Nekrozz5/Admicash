// También se ejecuta dentro de la imagen, por stdin, sin red exterior.
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const { setTimeout: esperar } = require('node:timers/promises');
const { exportJWK, generateKeyPair, SignJWT } = require('jose');

const archivo = path.resolve('deploy/panel/entrada.cjs');
const { iniciarEntrada, iniciarSonda } = require(archivo);
const host = 'panel.admicash.com';
const config = {
    equipo: 'empresa-ficticia', audiencia: randomBytes(32).toString('hex'),
    titular: 'prueba@example.invalid', vence: Math.floor(Date.now() / 1000) + 1200
};
const texto = JSON.stringify(config);

function consultar(token, cambios = {}) {
    return new Promise((resolve, reject) => {
        const headers = { host, 'x-forwarded-proto': 'https', ...cambios };
        if (token) headers['cf-access-jwt-assertion'] = token;
        const req = http.get({
            host: '127.0.0.1', port: 3100, path: '/verificar-entrada', timeout: 3000,
            agent: false, headers
        }, res => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
        });
        req.on('timeout', () => req.destroy(new Error('Tiempo agotado.')));
        req.on('error', reject);
    });
}

async function credencial() {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const kid = randomUUID();
    const jwks = { keys: [{ ...await exportJWK(publicKey), alg: 'RS256', use: 'sig', kid }] };
    const token = await new SignJWT({ type: 'app', email: config.titular })
        .setIssuer('https://empresa-ficticia.cloudflareaccess.com')
        .setAudience([config.audiencia]).setSubject(randomUUID())
        .setProtectedHeader({ alg: 'RS256', kid }).setIssuedAt().setNotBefore('0s')
        .setExpirationTime('25m').sign(privateKey);
    return { jwks, token };
}

test('configuración estricta y separación de las claves de laboratorio', async () => {
    for (const cambio of [{ vence: 0 }, { vence: config.vence + 1800 }, { vence: 'nunca' },
        { equipo: 'otro.example' }, { puerto: 8080 }, { jwks: {} }, { dominio: 'admicash.test' }]) {
        await assert.rejects(iniciarSonda(JSON.stringify({ ...config, ...cambio })));
    }
    await assert.rejects(iniciarSonda(undefined));
    await assert.rejects(iniciarEntrada({ ...config, dominio: 'admicash.com', jwks: (await credencial()).jwks }));
});

test('clave rotada, caché limitada, sin redirecciones ni confianza en datos obsoletos', async t => {
    const a = await credencial();
    const b = await credencial();
    let reloj = Date.now();
    let origen = () => Response.json(a.jwks);
    const consultas = [];
    t.mock.method(Date, 'now', () => reloj);
    t.mock.method(globalThis, 'fetch', async (url, opciones) => {
        consultas.push({ url, opciones });
        return origen();
    });
    const sonda = await iniciarSonda(texto);
    t.after(sonda.cerrar);
    assert.equal(sonda.puerto, 3100);
    assert.equal(await consultar(), 403);
    assert.equal(await consultar(a.token, { host: 'caja.admicash.com' }), 403);
    assert.equal(consultas.length, 0);
    assert.equal(await consultar(a.token), 204);
    assert.equal(await consultar(a.token), 204);
    assert.equal(await consultar(b.token), 403);
    assert.equal(consultas.length, 1);
    reloj += 31000;
    origen = () => Response.json(b.jwks);
    assert.equal(await consultar(b.token), 204);
    assert.equal(await consultar(a.token), 403);
    assert.equal(consultas.length, 2);
    reloj += 301000;
    origen = () => Response.redirect('https://example.invalid/');
    assert.equal(await consultar(b.token), 403);
    origen = () => { throw new Error('Servicio de claves no disponible'); };
    assert.equal(await consultar(b.token), 403);
    origen = () => Response.json(b.jwks);
    assert.equal(await consultar(b.token), 204);
    assert.equal(consultas.length, 5);
    for (const { url, opciones } of consultas) {
        assert.equal(url, 'https://empresa-ficticia.cloudflareaccess.com/cdn-cgi/access/certs');
        assert.equal(opciones.redirect, 'manual');
        assert.equal(opciones.method, 'GET');
        assert.ok(opciones.signal instanceof AbortSignal);
        assert.deepEqual([...new Headers(opciones.headers).keys()].sort(), ['accept', 'user-agent']);
    }
});

test('la ventana vence durante una verificación y no se emite el 204', async t => {
    const { token, jwks } = await credencial();
    let reloj = Date.now();
    t.mock.method(Date, 'now', () => reloj);
    t.mock.method(globalThis, 'fetch', async () => {
        reloj = config.vence * 1000;
        return Response.json(jwks);
    });
    const sonda = await iniciarSonda(texto);
    t.after(sonda.cerrar);
    assert.equal(await consultar(token), 404);
    assert.equal(await consultar(token), 404);
});

test('el proceso falla sin configuración y se retira limpiamente al recibir SIGTERM', async t => {
    const fallo = spawnSync(process.execPath, [archivo], { env: {}, timeout: 5000, encoding: 'utf8' });
    assert.equal(fallo.status, 1);
    assert.equal(fallo.stderr.trim(), 'No se pudo iniciar la sonda del panel.');
    const hijo = spawn(process.execPath, [archivo], { env: { PANEL_SONDA_CONFIG: texto }, timeout: 10000 });
    const fin = once(hijo, 'exit');
    t.after(() => { if (hijo.exitCode === null && !hijo.killed) hijo.kill('SIGKILL'); });
    let bytes = 0;
    for (const stream of [hijo.stdout, hijo.stderr]) stream.on('data', data => { bytes += data.length; });
    let estado;
    for (let i = 0; i < 100 && hijo.exitCode === null; i++) {
        try { estado = await consultar(); break; }
        catch (e) { if (e.code !== 'ECONNREFUSED') throw e; }
        await esperar(25);
    }
    assert.equal(estado, 403);
    assert.equal(hijo.kill('SIGTERM'), true);
    assert.deepEqual(await fin, [0, null]);
    assert.equal(bytes, 0);
    await assert.rejects(consultar(), { code: 'ECONNREFUSED' });
});
