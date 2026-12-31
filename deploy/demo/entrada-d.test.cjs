// Ejecutar desde la raíz, en una copia aislada sin salida de red.
// Nginx real, dos servidores HTTP de ensayo y un socket privado de entrada.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const http = require('node:http');
const { setTimeout: esperar } = require('node:timers/promises');

async function destino(nombre, recibidas) {
    const servidor = http.createServer((req, res) => {
        recibidas.push({ nombre, host: req.headers.host, marca: req.headers['x-panel-ingress'] });
        res.end(nombre);
    });
    servidor.listen(0, '127.0.0.1');
    await once(servidor, 'listening');
    return servidor;
}

function consultar(socketPath, host, path = '/', method = 'GET') {
    return new Promise((resolve, reject) => {
        const req = http.request({
            socketPath, method, path, agent: false, timeout: 3000,
            headers: { host, 'X-Panel-Ingress': 'marca-de-ensayo', 'X-Forwarded-Proto': 'https' }
        }, res => {
            res.resume();
            res.on('end', () => resolve({ codigo: res.statusCode, cache: res.headers['cache-control'] }));
        });
        req.on('timeout', () => req.destroy(new Error('La entrada no respondió.')));
        req.on('error', reject);
        req.end();
    });
}

test('entrada compartida con el panel cerrado y la demo independiente', async t => {
    const dir = mkdtempSync('/tmp/entrada-d-');
    const socket = dir + '/entrada.sock';
    const recibidas = [];
    let web, demo, nginx;
    t.after(async () => {
        if (nginx?.pid && nginx.exitCode === null && nginx.signalCode === null) {
            const cierre = once(nginx, 'exit');
            nginx.kill('SIGTERM');
            await cierre;
        }
        for (const servidor of [web, demo]) {
            if (servidor?.listening) await new Promise(resolve => servidor.close(resolve));
        }
        rmSync(dir, { recursive: true, force: true });
    });
    web = await destino('web', recibidas);
    demo = await destino('demo', recibidas);

    const config = readFileSync('deploy/demo/entrada.conf', 'utf8')
        .replaceAll('/tmp/', dir + '/')
        .replaceAll('listen 127.0.0.1:3000', 'listen unix:' + socket)
        .replaceAll(/listen \[::1\]:3000[^;]*;/g, '')
        .replaceAll('127.0.0.1:3001', '127.0.0.1:' + web.address().port)
        .replaceAll('demo.cajas.internal:3200 resolve', '127.0.0.1:' + demo.address().port);
    writeFileSync(dir + '/nginx.conf', config);
    const args = ['-p', dir, '-c', dir + '/nginx.conf', '-e', 'stderr'];
    execFileSync('nginx', [...args, '-t']);
    nginx = spawn('nginx', [...args, '-g', 'daemon off; master_process off;'], { stdio: 'inherit' });
    for (let i = 0; i < 100 && !existsSync(socket) && nginx.exitCode === null; i++) await esperar(20);
    assert.ok(existsSync(socket), 'Nginx no abrió su socket');

    await t.test('el panel se deniega en la entrada sin contactar con los servidores', async () => {
        for (const [ruta, metodo] of [['/', 'GET'], ['/plataforma', 'GET'], ['/caja/pos', 'GET'],
            ['/admin', 'GET'], ['/api/health', 'GET'], ['/plataforma', 'POST'], ['/plataforma/caso', 'HEAD']]) {
            const respuesta = await consultar(socket, 'PaNeL.admicash.com:443', ruta, metodo);
            assert.equal(respuesta.codigo, 404, metodo + ' ' + ruta);
            assert.match(respuesta.cache, /no-store/);
        }
        assert.equal(recibidas.length, 0);
    });
    await t.test('se conserva el host de cada destino y se descarta la marca de ingreso central', async () => {
        for (const alias of ['cafeteria', 'tresaromas', 'panel-2', 'demo-2', 'demo']) {
            const host = alias + '.admicash.com';
            assert.equal((await consultar(socket, host)).codigo, 200);
            assert.deepEqual(recibidas.at(-1), { nombre: alias === 'demo' ? 'demo' : 'web', host, marca: undefined });
        }
    });
    await t.test('apagar la demo conserva ambas cajas y la denegación central', async () => {
        await new Promise(resolve => demo.close(resolve));
        assert.equal((await consultar(socket, 'demo.admicash.com')).codigo, 503);
        for (const alias of ['cafeteria', 'tresaromas']) {
            assert.equal((await consultar(socket, alias + '.admicash.com')).codigo, 200);
        }
        assert.equal((await consultar(socket, 'panel.admicash.com')).codigo, 404);
    });
});
