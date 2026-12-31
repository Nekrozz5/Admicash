// Se ejecuta por stdin dentro de la imagen web. No necesita credenciales de negocio.
const assert = require('node:assert/strict');
const http = require('node:http');
const { setTimeout: esperar } = require('node:timers/promises');

function consultar(host, path, port = 3000, method = 'GET') {
    return new Promise((resolve, reject) => {
        const headers = { host, 'x-forwarded-proto': 'https', 'x-forwarded-port': '443' };
        const req = http.request({ hostname: '127.0.0.1', port, method, path, headers }, res => {
            let body = '';
            res.on('data', data => { body += data; });
            res.on('error', reject);
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
        });
        req.on('error', reject);
        req.setTimeout(6000, () => req.destroy(new Error('Respuesta fuera de plazo')));
        req.end();
    });
}

async function comprobar() {
    assert.equal(require('./package.json').version, process.argv[2]);
    assert.equal(process.env.PANEL_HABILITADO, 'false');
    const negocios = ['cafeteria.admicash.com', 'tresaromas.admicash.com'];
    const panel = 'panel.admicash.com';
    for (let intento = 0; intento < 60; intento++) {
        const r = await consultar(negocios[0], '/api/health').catch(() => null);
        if (r?.status === 200) break;
        assert.ok(intento < 59, 'No arrancó la pareja web y entrada');
        await esperar(1000);
    }
    for (const [ruta, metodo] of [['/', 'GET'], ['/plataforma', 'GET'], ['/plataforma/negocios', 'GET'],
        ['/plataforma', 'POST'], ['/api/health', 'GET']]) {
        const r = await consultar(panel, ruta, 3000, metodo);
        assert.equal(r.status, 404, ruta);
        assert.match(r.headers['cache-control'] || '', /no-store/);
        assert.equal(r.headers.location, undefined);
        assert.equal(r.headers['set-cookie'], undefined);
    }
    assert.equal((await consultar(panel, '/plataforma', 3001)).status, 404);
    assert.equal((await consultar('demo.admicash.com', '/api/health')).status, 503);
    for (const host of negocios) {
        const r = await consultar(host, '/api/health');
        assert.equal(r.status, 200);
        assert.equal(JSON.parse(r.body).status, 'ok');
        assert.equal((await consultar(host, '/plataforma')).status, 404);
    }
    console.log('Panel cerrado en entrada y web. Demo sin servicio. Dos dominios saludables y separados del panel.');
}

comprobar().catch(e => {
    console.error(e.name, e.code || '', e.message.slice(0, 160));
    process.exitCode = 1;
});
