// Este proceso existe únicamente en la imagen de demostración.
const http = require('node:http');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { preparar, iniciar, cabeceras } = require('./instancias');

const visitas = new Map();
// Tras crear la visita solo se permiten destinos internos conocidos.
const destinos = [
    '/', '/caja', '/caja/pos', '/caja/movimientos', '/admin', '/admin/arqueos', '/admin/catalogo',
    '/admin/configuracion', '/admin/exportacion', '/admin/insumos', '/admin/inteligencia',
    '/admin/resumen', '/admin/soporte', '/admin/sucursales', '/admin/usuarios'
];
const separada = process.env.MODO_DEMO === 'separada';
const cupos = new Set(separada ? [1] : [1, 2, 3]);
const socket = '/entrada/demo.sock';
const local = process.env.PRUEBA_LOCAL === '1';
const compartida = separada || process.env.MODO_DEMO === 'ecs';
const nombre = local ? 'visita_demo' : '__Host-visita_demo';
const atributos = '; Path=/; HttpOnly; SameSite=Lax' + (local ? '' : '; Secure');
const caducidad = 25 * 60_000;
const errorFatal = error => {
    console.error('Error en el ciclo de vida de la demo:', error.code || error.message?.slice(0, 120));
    process.exit(1);
};

function finalizar(id) {
    const visita = visitas.get(id);
    if (!visita) return;
    visitas.delete(id);
    visita.cerrar().then(() => cupos.add(visita.numero)).catch(errorFatal);
}
setInterval(() => {
    for (const [id, visita] of visitas) {
        if (Date.now() - visita.ultima > 10 * 60_000 || Date.now() >= visita.finVisita) finalizar(id);
    }
}, 15000).unref();

async function atender(req, res) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    const denegar = (estado, mensaje) => res.writeHead(estado, { 'Content-Type': 'text/plain; charset=utf-8' }).end(mensaje);
    const host = req.headers.host;
    const permitido = local ? host === '127.0.0.1:4173' : compartida ? host === 'demo.admicash.com'
        : host === process.env.DOMINIO_DEMO && /^d[a-z0-9]+\.cloudfront\.net$/.test(host);
    if (!permitido || (req.headers['x-forwarded-host'] && req.headers['x-forwarded-host'] !== host)) {
        return denegar(403, 'Dominio incorrecto.');
    }
    const origen = (local ? 'http://' : 'https://') + host;
    const lectura = ['GET', 'HEAD'].includes(req.method);
    if ((!lectura || req.headers.origin) && req.headers.origin !== origen) return denegar(403, 'Origen incorrecto.');
    if (!/^\/(?![\/\\])/.test(req.url)) return denegar(400, 'Ruta incorrecta.');
    const ruta = req.url.split('?')[0];
    if (ruta === '/api/health' && lectura) {
        return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"status":"ok"}');
    }
    const cookies = (req.headers.cookie || '').split(/;\s*/);
    const id = cookies.find(c => c.startsWith(nombre + '='))?.slice(nombre.length + 1);
    const visita = visitas.get(id);
    if (!visita || visita.finVisita <= Date.now()) {
        if (visita) finalizar(id);
        if (req.method !== 'GET' || !/^\/(?:$|(?:admin|caja)(?:\/|$))/.test(ruta) || !req.headers.accept?.includes('text/html')) {
            return denegar(401, 'Demo terminada. Recarga la página para volver a empezar.');
        }
        const [numero] = cupos;
        if (!numero) {
            res.setHeader('Retry-After', '60');
            return denegar(503, 'La demo está en uso. Vuelve a intentarlo en unos minutos.');
        }
        cupos.delete(numero);
        const nueva = await iniciar(numero);
        const codigo = randomUUID();
        visitas.set(codigo, { ...nueva, numero, ultima: Date.now(), finVisita: Date.now() + caducidad });
        nueva.fin.then(() => finalizar(codigo));
        res.setHeader('Set-Cookie', [nombre + '=' + codigo + atributos, nueva.cookie]);
        res.setHeader('Clear-Site-Data', '"storage"');
        const destino = destinos.find(pagina => pagina === ruta) ?? '/';
        return res.writeHead(303, { Location: destino }).end();
    }
    visita.ultima = Date.now();
    // El origen recibido se comprueba antes de adaptar Host y Origin al nombre privado de Next.
    const headers = { ...cabeceras };
    for (const clave of ['content-type','content-length','accept','accept-language','accept-encoding',
        'next-action','next-router-state-tree','next-router-prefetch','next-url','rsc','user-agent']) {
        if (req.headers[clave]) headers[clave] = req.headers[clave];
    }
    headers.cookie = cookies.filter(c => c.startsWith('pos_session=')).join('; ');
    const siguiente = http.request({ host: '127.0.0.1', port: visita.puerto, path: req.url,
        method: req.method, headers, agent: false, timeout: 30000 }, respuesta => {
        const salida = { ...respuesta.headers, 'cache-control': 'private, no-store' };
        delete salida.connection;
        if (ruta === '/api/auth' && req.method === 'POST' && respuesta.statusCode === 200) {
            salida['set-cookie'] = [nombre + '=; Max-Age=0' + atributos, 'pos_session=; Max-Age=0' + atributos];
            salida['clear-site-data'] = '"storage"';
            respuesta.once('end', () => finalizar(id));
        }
        if (salida.location?.startsWith(cabeceras.origin + '/')) salida.location = salida.location.slice(cabeceras.origin.length);
        res.writeHead(respuesta.statusCode, salida);
        respuesta.on('error', () => res.destroy()).pipe(res);
    });
    siguiente.on('error', () => res.headersSent ? res.destroy() : denegar(503, 'Recarga para comenzar de nuevo.'));
    siguiente.on('timeout', () => siguiente.destroy());
    req.on('aborted', () => siguiente.destroy()).pipe(siguiente);
}

preparar().then(() => {
    const servidor = http.createServer((req, res) => atender(req, res).catch(errorFatal));
    if (compartida) {
        servidor.listen(3200, separada ? '0.0.0.0' : '127.0.0.1', () => console.log('Demo preparada'));
        return;
    }
    fs.rmSync(socket, { force: true });
    servidor.listen(socket, () => {
        fs.chmodSync(socket, 0o666);
        console.log('Demo preparada');
    });
}).catch(errorFatal);
