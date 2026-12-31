// El frontal TLS simula la selección de ruta del túnel. Detrás está la
// configuración compartida real, con sockets y nombres del laboratorio.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const { plantillaOrigen } = require('./origen.cjs');
const { setTimeout: esperar } = require('node:timers/promises');

function sigueActivo(pid) {
    try {
        process.kill(pid, 0); // Consulta de existencia sin enviar ninguna señal.
        return true;
    } catch (error) {
        if (error.code === 'ESRCH') return false;
        throw error;
    }
}

function consultar(opciones, solicitudes = http) {
    return new Promise((resolve, reject) => {
        const req = solicitudes.request({ agent: false, timeout: 3000, ...opciones }, res => {
            let cuerpo = '';
            res.setEncoding('utf8');
            res.on('data', fragmento => { cuerpo += fragmento; });
            res.on('end', () => resolve({ estado: res.statusCode, cabeceras: res.headers, cuerpo }));
            res.on('error', reject);
        });
        req.on('timeout', () => req.destroy(new Error('Tiempo de espera de la entrada agotado.')));
        req.on('error', reject);
        req.end();
    });
}

async function montarFrontal(t, { confiarEnOrigen = true } = {}) {
    const dir = mkdtempSync('/tmp/entrada-panel-');
    const recibidas = [];
    const negocios = http.createServer((req, res) => {
        recibidas.push(req.headers.host);
        res.end(req.headers.host);
    });
    let nginx;
    t.after(async () => {
        if (nginx?.pid && nginx.exitCode === null && nginx.signalCode === null) {
            const fin = once(nginx, 'exit');
            nginx.kill('SIGTERM');
            await fin;
        }
        if (negocios.listening) await new Promise(resolve => negocios.close(resolve));
        rmSync(dir, { recursive: true, force: true });
    });
    negocios.listen(0, '127.0.0.1');
    await once(negocios, 'listening');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
        '-subj', '/CN=*.admicash.test', '-addext', 'subjectAltName=DNS:*.admicash.test',
        '-keyout', dir + '/tls.key', '-out', dir + '/tls.crt'], { stdio: 'ignore' });
    const ca = readFileSync(dir + '/tls.crt');
    if (confiarEnOrigen) {
        writeFileSync(dir + '/ca.crt', ca);
    } else {
        execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
            '-subj', '/CN=Otra autoridad de ensayo', '-keyout', dir + '/otra.key',
            '-out', dir + '/ca.crt'], { stdio: 'ignore' });
    }
    const socketPath = dir + '/tls.sock';
    const entrar = (host, path, cabeceras = {}, method = 'GET') => consultar({
        socketPath, servername: host, ca, rejectUnauthorized: true, path, method,
        headers: { host, ...cabeceras }
    }, https);
    // Simula lo que recibe la entrada privada después de que el conector establezca TLS.
    const alOrigen = cabeceras => consultar({
        socketPath: dir + '/origen.sock', servername: 'panel.admicash.test', ca,
        rejectUnauthorized: true, path: '/plataforma',
        headers: { host: 'panel.admicash.test', ...cabeceras }
    }, https);

    const base = readFileSync('deploy/demo/entrada.conf', 'utf8')
        .replaceAll('/tmp/', dir + '/')
        .replaceAll('listen 127.0.0.1:3000', 'listen unix:' + dir + '/compartida.sock')
        .replaceAll(/listen \[::1\]:3000[^;]*;/g, '')
        .replaceAll('127.0.0.1:3001', '127.0.0.1:' + negocios.address().port)
        .replaceAll('admicash.com', 'admicash.test');
    const args = ['-p', dir, '-c', dir + '/nginx.conf', '-e', 'stderr'];
    assert.match(base, /^worker_processes\s+1;/m);
    let anterior;

    async function configurar(etapa, puerto, aplicacion) {
        const tls = [
            'listen unix:' + socketPath + ' ssl;',
            'ssl_certificate ' + dir + '/tls.crt;',
            'ssl_certificate_key ' + dir + '/tls.key;',
            'proxy_set_header Host $http_host;',
            'proxy_set_header X-Forwarded-Proto $scheme;',
            'proxy_set_header Connection close;'
        ].join('\n');
        const frontal = [
            'upstream compartida { server unix:' + dir + '/compartida.sock; }',
            'server {', tls, 'server_name *.admicash.test;',
            'location = /fase-laboratorio { add_header X-Worker $pid; return 200 "' + etapa + '"; }',
            'location / { proxy_pass http://compartida; }', '}'
        ];
        if (aplicacion) {
            frontal.push(plantillaOrigen({ ...aplicacion, escucha: 'unix:' + socketPath, sonda: puerto }));
        } else if (puerto) {
            frontal.push('server {', tls, 'server_name panel.admicash.test;',
                'location / { proxy_pass http://127.0.0.1:' + puerto + '; }', '}');
        }
        writeFileSync(dir + '/nginx.conf', base.replace(/}\s*$/, () => frontal.join('\n') + '\n}\n'), { mode: 0o600 });
        execFileSync('nginx', [...args, '-t']);
        if (nginx) nginx.kill('SIGHUP');
        else nginx = spawn('nginx', [...args, '-g', 'daemon off;'], { stdio: 'inherit' });

        // Tras HUP la generación anterior aún puede atender conexiones en el mismo socket.
        // Sincronizar solo el marcador. Cada petición bajo prueba se hace una única vez.
        for (let i = 0; i < 120 && nginx.exitCode === null; i++) {
            const fase = await entrar('estado.admicash.test', '/fase-laboratorio').catch(e => {
                if (!['ENOENT', 'ECONNREFUSED'].includes(e.code)) throw e;
            });
            if (fase?.cuerpo === etapa) {
                const actual = Number(fase.cabeceras['x-worker']);
                assert.ok(Number.isSafeInteger(actual) && actual > 0);
                assert.notEqual(actual, anterior);
                if (anterior && sigueActivo(anterior)) {
                    t.diagnostic('Fase ' + etapa + ' visible con el proceso anterior aún activo.');
                    for (let j = 0; j < 120 && sigueActivo(anterior); j++) await esperar(25);
                    assert.ok(!sigueActivo(anterior), 'El proceso anterior de Nginx no terminó.');
                }
                assert.ok(sigueActivo(actual));
                anterior = actual;
                return;
            }
            await esperar(25);
        }
        assert.fail('Nginx no quedó listo en la fase ' + etapa);
    }
    return { configurar, entrar, alOrigen, recibidas, puertoTestigo: negocios.address().port };
}

module.exports = { consultar, montarFrontal };
