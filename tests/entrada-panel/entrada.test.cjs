const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { exportJWK, generateKeyPair, SignJWT } = require('jose');
const { iniciarEntrada } = require('../../deploy/panel/entrada.cjs');
const { consultar, montarFrontal } = require('./nginx.cjs');

const dominio = 'admicash.test';
const panel = 'panel.' + dominio;
const cajas = ['cafeteria.' + dominio, 'tresaromas.' + dominio];
const ruta = '/verificar-entrada';
const nombreJWT = 'cf-access-jwt-assertion';

async function identidad() {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const kid = randomUUID();
    const equipo = 'ensayo-local';
    const audiencia = randomBytes(32).toString('hex');
    const titular = 'titular@example.invalid';
    const jwks = { keys: [{ ...await exportJWK(publicKey), kid, alg: 'RS256', use: 'sig' }] };
    const ahora = Math.floor(Date.now() / 1000);
    const datos = {
        iss: 'https://' + equipo + '.cloudflareaccess.com', aud: [audiencia],
        sub: randomUUID(), type: 'app', email: titular,
        iat: ahora, nbf: ahora - 5, exp: ahora + 300
    };
    const emitir = (cambios, clave = privateKey, id = kid) =>
        new SignJWT({ ...datos, ...cambios }).setProtectedHeader({ alg: 'RS256', kid: id }).sign(clave);
    return { config: { dominio, equipo, audiencia, titular, jwks }, emitir, ahora };
}

function comprobar(res, estado) {
    assert.equal(res.estado, estado);
    assert.equal(res.cuerpo, '');
    assert.match(res.cabeceras['cache-control'], /no-store/);
    for (const h of ['set-cookie', 'location', 'x-panel-ingress', nombreJWT]) {
        assert.ok(!(h in res.cabeceras), 'Cabecera inesperada en la respuesta');
    }
}

test('entrada exclusiva sin acceso al POS ni sesión del panel', async t => {
    const { config, emitir, ahora } = await identidad();
    const token = await emitir();
    const prueba = { [nombreJWT]: token };
    const { puerto, cerrar } = await iniciarEntrada(config);
    t.after(cerrar);
    const directa = (cambios, path = ruta, method = 'GET') => consultar({
        host: '127.0.0.1', port: puerto, path, method,
        headers: { host: panel, 'x-forwarded-proto': 'https', ...cambios }
    });

    await t.test('la configuración incompleta nunca abre la escucha', async () => {
        for (const cambio of [{ dominio: 'otro.test' }, { equipo: '' }, { audiencia: '' },
            { titular: '' }, { jwks: { keys: [] } }]) {
            await assert.rejects(iniciarEntrada({ ...config, ...cambio }), /ensayo/);
        }
    });
    await t.test('GET y HEAD válidos solo en la ruta de prueba', async () => {
        comprobar(await directa(prueba), 204);
        comprobar(await directa({ ...prueba, origin: 'https://' + panel }, ruta, 'HEAD'), 204);
        for (const path of ['/', '/plataforma', '/caja/pos', '/admin', ruta + '?otro=1']) {
            comprobar(await directa(prueba, path), 404);
        }
        comprobar(await directa(prueba, ruta, 'POST'), 404);
    });
    await t.test('sin credencial, cookie sola y cabeceras ambiguas o ajenas', async () => {
        comprobar(await directa({}), 403);
        comprobar(await directa({ cookie: 'CF_Authorization=' + token }), 403);
        for (const cambio of [{ host: cajas[0] }, { host: panel + ':3001' }, { host: 'demo.' + dominio },
            { origin: 'https://' + cajas[1] }, { 'x-forwarded-proto': 'http' },
            { 'x-forwarded-host': cajas[0] }, { 'x-forwarded-port': '3001' },
            { forwarded: 'proto=https' }, { 'x-panel-ingress': 'simulada' },
            { [nombreJWT]: [token, token] }, { [nombreJWT]: 'invalida' }]) {
            comprobar(await directa({ ...prueba, ...cambio }), 403);
        }
    });
    await t.test('firma, emisor, audiencia, plazos y titular de la aplicación', async () => {
        const ajena = await generateKeyPair('RS256');
        comprobar(await directa({ [nombreJWT]: await emitir({}, ajena.privateKey) }), 403);
        comprobar(await directa({ [nombreJWT]: await emitir({}, undefined, randomUUID()) }), 403);
        for (const cambio of [{ iss: 'https://equipo-ajeno.cloudflareaccess.com' },
            { aud: ['otra'] }, { aud: [config.audiencia, 'otra'] }, { exp: ahora - 1 },
            { nbf: ahora + 60 }, { iat: ahora + 60 }, { exp: undefined }, { type: 'org' },
            { email: 'otro@example.invalid' }, { sub: '' }, { email: undefined }]) {
            comprobar(await directa({ [nombreJWT]: await emitir(cambio) }), 403);
        }
    });
});

test('HTTPS, precedencia de la ruta y reversión con dos negocios', async t => {
    const { config, emitir } = await identidad();
    const prueba = { [nombreJWT]: await emitir() };
    const frontal = await montarFrontal(t);
    let sonda;
    t.after(async () => { if (sonda) await sonda.cerrar(); });

    async function verificarCajas() {
        for (const host of cajas) {
            const res = await frontal.entrar(host, '/admin');
            assert.equal(res.estado, 200);
            assert.equal(res.cuerpo, host);
        }
    }
    async function verificarCierre() {
        for (const path of [ruta, '/', '/plataforma', '/caja/pos', '/admin']) {
            const res = await frontal.entrar(panel, path, prueba);
            assert.equal(res.estado, 404);
            assert.match(res.cabeceras['cache-control'], /no-store/);
        }
    }
    await frontal.configurar('antes');
    await verificarCierre();
    await verificarCajas();
    sonda = await iniciarEntrada(config);
    await frontal.configurar('durante', sonda.puerto);
    comprobar(await frontal.entrar(panel, ruta), 403);
    comprobar(await frontal.entrar(panel, ruta, {
        [nombreJWT]: await emitir({ email: 'otro@example.invalid' })
    }), 403);
    comprobar(await frontal.entrar(panel, ruta, prueba), 204);
    comprobar(await frontal.entrar(panel, '/plataforma', prueba), 404);
    comprobar(await frontal.entrar(panel, ruta, prueba, 'POST'), 404);
    await verificarCajas();

    // Restaurar el comodín antes de parar la entrada, como en una retirada controlada.
    await frontal.configurar('despues');
    await verificarCierre();
    await sonda.cerrar();
    sonda = null;
    await verificarCajas();
    assert.deepEqual(frontal.recibidas, [...cajas, ...cajas, ...cajas]);
});

test('D03 · el conector corta el paso si la autoridad del origen no coincide', async t => {
    const { config, emitir } = await identidad();
    const sonda = await iniciarEntrada(config);
    t.after(sonda.cerrar);
    const frontal = await montarFrontal(t, { confiarEnOrigen: false });
    // El receptor de los negocios sirve aquí de testigo de cualquier reenvío indebido.
    await frontal.configurar('sin-confianza', sonda.puerto, {
        app: frontal.puertoTestigo, marca: randomBytes(32).toString('hex')
    });
    const respuesta = await frontal.entrar(panel, '/plataforma', { [nombreJWT]: await emitir() });
    assert.equal(respuesta.estado, 502);
    assert.match(respuesta.cabeceras['cache-control'], /no-store/);
    assert.deepEqual(frontal.recibidas, []);
});

test('D03 · la aplicación recibe solo la identidad de transporte y las cookies del panel', async t => {
    const { config, emitir } = await identidad();
    const sonda = await iniciarEntrada(config);
    t.after(sonda.cerrar);
    const frontal = await montarFrontal(t);
    const marca = randomBytes(32).toString('hex');
    const sesion = '__Host-admicash_panel=' + randomBytes(32).toString('hex');
    const solicitudes = [];
    const app = require('node:http').createServer((req, res) => {
        const h = req.headersDistinct;
        solicitudes.push({
            host: h.host, metodo: req.method, origen: h.origin, puerto: h['x-forwarded-port'],
            reenviado: h['x-forwarded-host'], protocolo: h['x-forwarded-proto'],
            marcaPropia: h['x-panel-ingress']?.length === 1 && h['x-panel-ingress'][0] === marca,
            soloSesion: h.cookie?.length === 1 && h.cookie[0] === sesion + ';',
            privada: ![nombreJWT, 'authorization', 'cf-access-authenticated-user-email', 'forwarded']
                .some(nombre => nombre in h)
        });
        res.writeHead(200, { 'Cache-Control': 'public', 'X-Panel-Ingress': 'eco', [nombreJWT]: 'eco' });
        res.end();
    });
    t.after(() => new Promise(resolve => app.close(resolve)));
    await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
    await frontal.configurar('origen', sonda.puerto, { app: app.address().port, marca });
    const origen = 'https://' + panel;
    const autorizada = {
        [nombreJWT]: await emitir(), origin: origen,
        cookie: 'CF_Authorization=ficticia; ' + sesion + '; pos_session=ficticia',
        authorization: 'Bearer ficticia', 'cf-access-authenticated-user-email': 'otra@example.invalid',
        'x-panel-ingress': 'externa', 'x-forwarded-port': '3001', 'x-forwarded-proto': 'http',
        'x-forwarded-host': cajas[1], forwarded: 'proto=http'
    };
    // TLS en el segundo tramo por sí solo no acredita el protocolo del visitante.
    const protocolo = 'x-forwarded-proto';
    const desdeConector = { [nombreJWT]: autorizada[nombreJWT], origin: origen, cookie: sesion };
    for (const valor of [undefined, '', 'http', 'HTTPS', 'https,http', ['https', 'http'], ['https', 'https']]) {
        const cabeceras = valor === undefined ? desdeConector : { ...desdeConector, [protocolo]: valor };
        const denegada = await frontal.alOrigen(cabeceras);
        assert.equal(denegada.estado, 403);
        assert.match(denegada.cabeceras['cache-control'], /no-store/);
        assert.ok(!denegada.cabeceras['set-cookie']);
    }
    assert.equal(solicitudes.length, 0);
    for (const cambio of [
        { [nombreJWT]: '' }, { [nombreJWT]: await emitir({ email: 'otra@example.invalid' }) },
        { origin: 'https://' + cajas[0] }, { cookie: sesion + '; ' + sesion },
        { cookie: sesion + '; otra=1; ' + sesion }
    ]) {
        const denegada = await frontal.entrar(panel, '/plataforma', { ...autorizada, ...cambio });
        assert.equal(denegada.estado, 403);
        assert.match(denegada.cabeceras['cache-control'], /no-store/);
    }
    for (const path of ['/_identidad', '/verificar-entrada', '/admin', '/caja/pos', '/api/caja']) {
        assert.equal((await frontal.entrar(panel, path, autorizada)).estado, 404);
    }
    assert.equal(solicitudes.length, 0);
    comprobar(await frontal.entrar(panel, '/plataforma?vista=negocios', autorizada), 200);
    assert.deepEqual(solicitudes, [{
        host: [panel], metodo: 'GET', origen: [origen], puerto: ['443'], reenviado: [panel],
        protocolo: ['https'], marcaPropia: true, soloSesion: true, privada: true
    }]);
    await sonda.cerrar();
    const caida = await frontal.entrar(panel, '/plataforma', autorizada);
    assert.ok(caida.estado >= 500 && caida.estado < 600);
    assert.match(caida.cabeceras['cache-control'], /no-store/);
    assert.equal(solicitudes.length, 1);
    assert.deepEqual(frontal.recibidas, []);
});
