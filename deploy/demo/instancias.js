const fs = require('node:fs/promises');
const http = require('node:http');
const { spawn, execFile } = require('node:child_process');
const { randomBytes, randomInt } = require('node:crypto');
const { setTimeout: esperar } = require('node:timers/promises');
const ejecutar = require('node:util').promisify(execFile);
const plantilla = '/tmp/plantilla';
const compartida = ['ecs', 'separada'].includes(process.env.MODO_DEMO);
const aleatoria = () => randomBytes(32).toString('hex');
const db = aleatoria();
const smtp = aleatoria();
const clave = 'Demo8' + aleatoria();
const cabeceras = { host: 'demo.admicash.invalid', origin: 'https://demo.admicash.invalid',
    'x-forwarded-proto': 'https', 'x-forwarded-port': '443' };
const iniciarPg = (ruta, puerto) => ejecutar('pg_ctl', ['-D', ruta, '-o',
    `-h 127.0.0.1 -p ${puerto} -k /tmp -F -c shared_buffers=8MB -c max_connections=24 -c jit=off`,
    '-l', '/dev/null', '-w', 'start']);
const apagarPg = ruta => ejecutar('pg_ctl', ['-D', ruta, '-m', 'fast', '-w', 'stop']);

async function preparar() {
    if (compartida) {
        if (process.getuid() !== 70 || process.cwd() !== '/app') throw Error('Se requiere la imagen de la demo.');
        if (['CONTROL_DATABASE_URL', 'TENANT_DATABASE_URLS_JSON', 'TENANT_SECRETS_PROVIDER',
            'DEVELOPER_PASSWORD', 'SESSION_SECRET', 'SMTP_ENCRYPTION_KEY'].some(k => process.env[k])) {
            throw Error('La demo no admite configuración ni secretos de la aplicación.');
        }
        // Fargate no admite tmpfs. Solo en la capa efímera y privada de este contenedor.
        // ECS puede reiniciarlo en la misma tarea después de una terminación inesperada.
        for (const ruta of [plantilla, '/tmp/visita-1', '/tmp/visita-2', '/tmp/visita-3']) {
            await fs.rm(ruta, { recursive: true, force: true });
        }
    } else if ((await fs.statfs('/tmp')).type !== 0x01021994 ||
        Object.keys(require('node:os').networkInterfaces()).some(red => red !== 'lo')) {
        throw Error('La demo solo puede funcionar con /tmp en RAM y red aislada.');
    }
    await fs.writeFile('/tmp/inicial', aleatoria(), { mode: 0o600 });
    await ejecutar('initdb', ['-D', plantilla, '--no-sync', '--encoding=UTF8', '--locale=C',
        '--auth-local=trust', '--auth-host=scram-sha-256', '--pwfile=/tmp/inicial']);
    await fs.unlink('/tmp/inicial');
    await iniciarPg(plantilla, 5400);
    try {
        await ejecutar(process.execPath, ['demo/plantilla.js'], { env: {
            PATH: process.env.PATH, NODE_ENV: 'production', SMTP_ENCRYPTION_KEY: smtp,
            DEMO_DB_PASSWORD: db, DEMO_SEED_PASSWORD: clave,
            DEMO_SEED_PIN: String(randomInt(10000000, 100000000))
        } });
    } finally {
        await apagarPg(plantilla);
    }
}

async function iniciar(numero) {
    const ruta = '/tmp/visita-' + numero;
    const puerto = 3100 + numero;
    const postgres = 5400 + numero;
    const conexion = `postgresql://ejemplo:${db}@127.0.0.1:${postgres}/`;
    // Copiar siempre el clúster detenido, nunca los datos de otro visitante.
    await fs.cp(plantilla, ruta, { recursive: true });
    await iniciarPg(ruta, postgres);
    const next = spawn(process.execPath, ['--max-old-space-size=192', '--require', './demo/sin-envios.js', 'node_modules/next/dist/bin/next',
        'start', '-H', '127.0.0.1', '-p', String(puerto)], { stdio: ['ignore', 'ignore', 'inherit'], env: {
        PATH: process.env.PATH, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
        SESSION_SECRET: aleatoria(), SMTP_ENCRYPTION_KEY: smtp, TENANCY_MODE: 'AWS_MULTI_TENANT',
        TRUST_PROXY: 'true', TENANT_HOST_SUFFIX: 'admicash.invalid', PG_POOL_MAX: '3',
        CONTROL_DATABASE_URL: conexion + 'control_demo',
        TENANT_DATABASE_URLS_JSON: JSON.stringify({ demo: conexion + 'negocio_demo' })
    } });
    const fin = new Promise(resolve => next.once('exit', resolve));
    async function cerrar() {
        next.kill('SIGTERM');
        const plazo = setTimeout(() => next.kill('SIGKILL'), 4000);
        await fin;
        clearTimeout(plazo);
        await apagarPg(ruta);
        await fs.rm(ruta, { recursive: true });
    }
    try {
        const origen = 'http://127.0.0.1:' + puerto;
        for (let i = 0; i < 300; i++) {
            if (next.exitCode !== null) throw Error('Next terminó al arrancar');
            const lista = await fetch(origen + '/api/health', { headers: cabeceras, signal: AbortSignal.timeout(2000) }).catch(() => null);
            if (lista?.ok) break;
            await esperar(150);
        }
        // Usar el flujo de acceso original de la propia instancia, sin alterar el control de sesión.
        const cookie = await new Promise((resolve, reject) => {
            const solicitud = http.request(origen + '/api/auth', {
                method: 'POST', headers: { ...cabeceras, 'content-type': 'application/json' },
                signal: AbortSignal.timeout(20000)
            }, respuesta => {
                const sesion = respuesta.headers['set-cookie']?.find(c => c.startsWith('pos_session='));
                respuesta.resume();
                if (respuesta.statusCode === 200 && sesion) resolve(sesion);
                else reject(Error('Acceso de demo fallido, HTTP ' + respuesta.statusCode));
            });
            solicitud.on('error', reject);
            solicitud.end(JSON.stringify({ accion: 'login', nombreUsuario: 'carlos', pin: clave }));
        });
        return { puerto, cookie, cerrar, fin };
    } catch (error) {
        await cerrar();
        throw error;
    }
}

module.exports = { preparar, iniciar, cabeceras };
