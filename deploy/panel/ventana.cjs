// Un proceso por ventana. Ni las credenciales del conector ni las de arranque
// deben llegar a la aplicación. El adaptador nunca crea cuentas ni bases.
'use strict';

const { X509Certificate, createPrivateKey } = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { chmodSync, readdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } = require('node:fs');
const { once } = require('node:events');
const { get } = require('node:http');
const { request } = require('node:https');
const { createSecureContext } = require('node:tls');
const { setTimeout: esperar } = require('node:timers/promises');
const { abrirVentana, plazosApertura } = require('./persistente.cjs');

function exigir(si) {
    if (!si) throw new Error('Entrada privada no disponible.');
}

// Único escritor del volumen efímero. El plazo opcional de consola solo
// acorta el máximo. Los otros contenedores reciben el volumen en lectura.
function nuevaApertura(inicio, tope) {
    exigir(tope === undefined || (typeof tope === 'string' && /^[1-9][0-9]{9}$/.test(tope)));
    return plazosApertura(inicio, tope === undefined ? undefined : Number(tope));
}

function prepararTarea() {
    const { inicio, limite } = nuevaApertura(Math.floor(Date.now() / 1000), process.env.PANEL_VENCE);
    const ca = new X509Certificate(Buffer.from(process.env.CA_PUBLICA_DER, 'base64'));
    exigir(ca.ca && Date.parse(ca.validFrom) <= Date.now() && Date.parse(ca.validTo) >= limite * 1000);
    exigir(readdirSync('/trabajo').length === 0 && readdirSync('/confianza').length === 0);
    chmodSync('/trabajo', 0o1777);
    chmodSync('/confianza', 0o755);
    for (const [ruta, valor] of [['ca.pem', ca.toString()], ['plazo.json', JSON.stringify({ inicio, limite })]]) {
        writeFileSync('/confianza/' + ruta, valor, { flag: 'wx' });
        chmodSync('/confianza/' + ruta, 0o444);
    }
}

function leerApertura(texto, ahora = Date.now()) {
    const { inicio, limite } = JSON.parse(texto);
    const plazos = plazosApertura(inicio, limite);
    exigir(limite === plazos.limite && inicio * 1000 <= ahora && ahora < plazos.vence * 1000);
    return plazos;
}

// Proceso esencial separado. Termina incluso si el bucle de Node del panel
// queda bloqueado o si el reloj de pared retrocede después del arranque.
async function esperarRespaldo(respaldo) {
    const restante = respaldo * 1000 - Date.now();
    const fin = performance.now() + restante;
    while (Date.now() < respaldo * 1000 && performance.now() < fin) {
        await esperar(Math.min(1000, fin - performance.now()));
    }
}

function preparar(dir, host, tls, fin, marca, puerto) {
    const cert = new X509Certificate(tls.certificado);
    exigir(!cert.ca && cert.checkHost(host, { wildcards: false, subject: 'never' })
        && Date.parse(cert.validFrom) <= Date.now() && Date.parse(cert.validTo) >= fin
        && cert.checkPrivateKey(createPrivateKey(tls.clave)));
    const guardar = (archivo, texto) => writeFileSync(dir + '/' + archivo, texto, { mode: 0o600, flag: 'wx' });
    guardar('tls.crt', tls.certificado);
    guardar('tls.key', tls.clave);
    const sitio = readFileSync(__dirname + '/origen.conf', 'utf8')
        .replaceAll('panel.admicash.test', host).replace('__ESCUCHA__', '127.0.0.1:8443')
        .replace('__SONDA__', String(puerto)).replace('__APP__', '3001').replace('__MARCA__', marca);
    const temporales = ['client_body', 'proxy', 'fastcgi', 'scgi', 'uwsgi']
        .map(nombre => nombre + '_temp_path ' + dir + '/' + nombre + ';').join('\n');
    guardar('nginx.conf', `worker_processes 1;
pid ${dir}/nginx.pid;
error_log /dev/null;
events { worker_connections 128; }
http {
    access_log off;
    server_tokens off;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_tickets off;
    proxy_http_version 1.1;
    proxy_redirect off;
    ${temporales}
    ${sitio}
}`);
}

// Antes de aceptar la ventana se exige el salto al panel en Next y rechazo
// por el frontal TLS sin identidad. No basta que el puerto esté ocupado.
async function esperarRespuesta(web, signal, frontal, ca) {
    const inicio = performance.now();
    const host = new URL(web.PANEL_ORIGEN).hostname;
    const secureContext = frontal ? createSecureContext({ ca }) : undefined;
    while (performance.now() - inicio < 20000) {
        signal.throwIfAborted();
        const ok = await new Promise(resolve => {
            const opciones = {
                hostname: '127.0.0.1', port: frontal ? 8443 : 3001, agent: false,
                headers: { host, 'x-forwarded-proto': 'https' }, path: '/', signal, timeout: 1500
            };
            if (!frontal) Object.assign(opciones.headers, {
                'x-forwarded-port': '443', 'x-forwarded-host': host, 'x-panel-ingress': web.PANEL_PROXY_SECRET
            });
            const recibir = res => {
                res.resume();
                resolve(frontal ? res.statusCode === 403 : res.statusCode === 307
                    && res.headers.location === web.PANEL_ORIGEN + '/plataforma');
            };
            if (frontal) Object.assign(opciones, { servername: host, secureContext, rejectUnauthorized: true });
            const req = frontal ? request(opciones, recibir) : get(opciones, recibir);
            req.on('timeout', () => req.destroy());
            req.on('error', () => resolve(false));
            if (frontal) req.end();
        });
        if (ok) return;
        await esperar(100, undefined, { signal });
    }
    exigir(false);
}

function adaptador({ acceso, tls }, externo) {
    const hijos = [];
    let dir, entrada, vigilar, detener;
    async function abrir({ web, vigente, signal, fallar, vence }) {
        const local = web.NODE_ENV === 'test';
        const host = local ? 'panel.admicash.test' : 'panel.admicash.com';
        const nginx = local ? '/run/nginx' : '/usr/sbin/nginx';
        exigir(web.PANEL_ORIGEN === 'https://' + host && !externo?.aborted && vigente());
        detener = () => fallar();
        externo?.addEventListener('abort', detener, { once: true });
        // Next carga automáticamente .env* si existen. Solo se admite la imagen
        // preparada o la copia en memoria sin archivos de configuración locales.
        exigir(!['.env', '.env.local', '.env.production', '.env.production.local'].some(f => existsSync(f)));
        const env = { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C', TZ: 'America/La_Paz' };
        const lanzar = async (nombre, args, entorno) => {
            exigir(vigente() && !signal.aborted);
            const hijo = spawn(nombre, args, { env: entorno, stdio: 'ignore' });
            const fin = new Promise(resolve => hijo.once('close', resolve));
            hijos.push({ hijo, fin });
            const fallo = () => { if (!signal.aborted) fallar(); };
            hijo.once('error', fallo);
            hijo.once('exit', fallo);
            await once(hijo, 'spawn');
        };
        dir = mkdtempSync('/tmp/admicash-ventana-');
        const { iniciarEntrada, iniciarSonda } = require('./entrada.cjs');
        entrada = local ? iniciarEntrada(acceso) : iniciarSonda(JSON.stringify({ ...acceso, vence }));
        const sonda = await entrada;
        exigir(vigente());
        preparar(dir, host, tls, vence * 1000, web.PANEL_PROXY_SECRET, sonda.puerto);
        const args = ['-p', dir + '/', '-e', 'stderr', '-c', dir + '/nginx.conf'];
        execFileSync(nginx, [...args, '-t'], { stdio: 'ignore', env, timeout: 3000 });
        await lanzar(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', '3001'],
            { ...env, ...web, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', PG_POOL_MAX: '3', PORT: '3001' });
        await esperarRespuesta(web, signal, false);
        await lanzar(nginx, [...args, '-g', 'daemon off;'], env);
        await esperarRespuesta(web, signal, true, tls.ca);
        exigir(vigente());
        vigilar = setInterval(() => { if (!vigente()) fallar(); }, 500);
    }
    async function cerrar() {
        clearInterval(vigilar);
        if (detener) externo?.removeEventListener('abort', detener);
        // Cortar la autorización y las dos escuchas antes de liberar el bloqueo.
        const sonda = entrada?.then(s => s.cerrar(), () => {});
        const cierres = hijos.reverse().map(async ({ hijo, fin }) => {
            if (hijo.pid && hijo.exitCode === null && hijo.signalCode === null) {
                hijo.kill('SIGTERM');
                const limite = setTimeout(() => hijo.kill('SIGKILL'), 4000);
                try { await fin; } finally { clearTimeout(limite); }
            }
        });
        await Promise.all([sonda, ...cierres]);
        if (dir) rmSync(dir, { recursive: true, force: false });
    }
    return { abrir, cerrar };
}

function iniciarPanel(datos, signal) {
    return abrirVentana(datos, adaptador(datos, signal));
}

function configurarPanel(texto, referencia, vence) {
    const datos = JSON.parse(texto);
    const contrato = JSON.parse(referencia);
    exigir(Object.keys(contrato).sort().join(',') === 'archivo,cafeteria,host,huella,titular,tresaromas'
        && Object.keys(datos).sort().join(',') === 'acceso,claves,tls,url'
        && Object.keys(datos.acceso).sort().join(',') === 'audiencia,equipo,titular'
        && Object.keys(datos.claves).sort().join(',') === 'PANEL_SESSION_KEY,PANEL_TOTP_KEY_V1'
        && Object.keys(datos.tls).sort().join(',') === 'ca,certificado,clave');
    return { ...datos, contrato, vence, ca: '/etc/ssl/certs/rds-global-bundle.pem' };
}

async function main() {
    process.umask(0o077);
    exigir(process.cwd() === '/app' && process.env.NODE_ENV === 'production'
        && process.env.PANEL_HABILITADO === 'false' && process.argv.length <= 3);
    const modo = process.argv[2];
    if (modo === '--preparar') {
        exigir(process.getuid() === 0);
        return prepararTarea();
    }
    exigir(process.getuid() !== 0);
    const { vence, respaldo } = leerApertura(readFileSync('/confianza/plazo.json', 'utf8'));
    if (modo === '--respaldo') return esperarRespaldo(respaldo);
    const ca = readFileSync('/confianza/ca.pem', 'utf8');
    if (modo === '--salud') {
        return esperarRespuesta({ PANEL_ORIGEN: 'https://panel.admicash.com' }, AbortSignal.timeout(3000), true, ca);
    }
    exigir(modo === undefined);
    const texto = process.env.PANEL_VENTANA;
    const referencia = process.env.PANEL_INVENTARIO;
    delete process.env.PANEL_VENTANA;
    delete process.env.PANEL_INVENTARIO;
    exigir(!Object.keys(process.env).some(k =>
        /DATABASE_URL|^PG(HOST|PORT|SERVICE|USER|PASSWORD|OPTIONS)|^RDS_|^TENANT_|^POS_|^TUNNEL_|^PANEL_(?!HABILITADO$)/.test(k)));
    const datos = configurarPanel(texto, referencia, vence);
    exigir(new X509Certificate(datos.tls.ca).raw.equals(new X509Certificate(ca).raw));
    datos.tls.ca = ca;
    const corte = new AbortController();
    let ventana;
    const salir = () => ventana ? ventana.cerrar() : corte.abort();
    for (const nombre of ['SIGTERM', 'SIGINT']) process.once(nombre, salir);
    ventana = await iniciarPanel(datos, corte.signal);
    console.log('Panel privado listo.');
    const motivo = await ventana.fin;
    console.log('Panel privado detenido.', motivo);
    if (motivo === 'fallo') process.exitCode = 1;
}

if (require.main === module) main().catch(() => {
    console.error('Panel cerrado. No se pudo verificar el arranque.');
    process.exitCode = 1;
});

module.exports = { iniciarPanel, configurarPanel, nuevaApertura, leerApertura, esperarRespaldo };
