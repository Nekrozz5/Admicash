// Sonda de ensayo. No abre una sesión, no reenvía tráfico y no carga el entorno del POS.
const http = require('node:http');
const { once } = require('node:events');
const { createLocalJWKSet, createRemoteJWKSet, jwtVerify } = require('jose');

const RUTA = '/verificar-entrada';
const PUERTO_SONDA = 3100;
const VENTANA_MAXIMA = 30 * 60 * 1000;

function prepararVerificador({ equipo, audiencia, titular }, clavesLocales) {
    if (typeof equipo !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(equipo)
        || typeof audiencia !== 'string' || !/^[a-f0-9]{64}$/.test(audiencia)
        || typeof titular !== 'string' || !/^[^@\s]+@[^@\s]+$/.test(titular)) {
        throw new Error('Configuración de ensayo incompleta o no válida.');
    }

    const issuer = 'https://' + equipo + '.cloudflareaccess.com';
    // El emisor se fija antes de recibir tráfico. Nunca se usa una URL del JWT.
    const resolver = clavesLocales ?? createRemoteJWKSet(new URL(issuer + '/cdn-cgi/access/certs'), {
        timeoutDuration: 3000, cooldownDuration: 30000, cacheMaxAge: 300000
    });
    return async token => {
        const { payload, protectedHeader } = await jwtVerify(token, resolver, {
            algorithms: ['RS256'], issuer, audience: audiencia,
            requiredClaims: ['exp', 'nbf', 'iat', 'type', 'sub', 'email']
        });
        return typeof protectedHeader.kid === 'string' && protectedHeader.kid.length > 0
            && payload.type === 'app' && typeof payload.sub === 'string' && !!payload.sub.trim()
            && payload.email === titular && payload.iat <= Math.floor(Date.now() / 1000)
            && (payload.aud === audiencia || (Array.isArray(payload.aud) && payload.aud.length === 1));
    };
}

function unico(cabeceras, nombre) {
    const valores = cabeceras[nombre];
    return valores?.length === 1 ? valores[0] : undefined;
}

function entradaValida(cabeceras, host) {
    return unico(cabeceras, 'host') === host
        && unico(cabeceras, 'x-forwarded-proto') === 'https'
        && !cabeceras.forwarded && !cabeceras['x-panel-ingress']
        && (!cabeceras.origin || unico(cabeceras, 'origin') === 'https://' + host)
        && (!cabeceras['x-forwarded-host'] || unico(cabeceras, 'x-forwarded-host') === host)
        && (!cabeceras['x-forwarded-port'] || unico(cabeceras, 'x-forwarded-port') === '443');
}

async function escuchar(host, puerto, verificar, vence = Infinity) {
    let temporizador;
    let cerrado = false;
    const vigente = () => !cerrado && Date.now() < vence;
    const servidor = http.createServer({ requestTimeout: 5000, headersTimeout: 5000 }, async (req, res) => {
        const responder = estado => {
            res.writeHead(estado, { 'Cache-Control': 'private, no-store', Connection: 'close' });
            res.end();
        };
        if (!vigente() || req.url !== RUTA || !['GET', 'HEAD'].includes(req.method)) return responder(404);
        const cabeceras = req.headersDistinct;
        const token = unico(cabeceras, 'cf-access-jwt-assertion');
        if (!token || !entradaValida(cabeceras, host)) return responder(403);
        // Toda denegación es opaca, incluida una clave desconocida o un token vencido.
        const autorizado = await verificar(token).catch(() => false);
        // Una petición puede quedar esperando la renovación de las claves al vencer.
        if (!res.destroyed) responder(!vigente() ? 404 : autorizado ? 204 : 403);
    });
    servidor.listen(puerto, '127.0.0.1');
    await once(servidor, 'listening');
    function cerrar() {
        if (cerrado) return;
        cerrado = true;
        clearTimeout(temporizador);
        return new Promise(resolve => {
            servidor.close(resolve);
            servidor.closeAllConnections();
        });
    }
    if (Number.isFinite(vence)) temporizador = setTimeout(cerrar, Math.max(0, vence - Date.now()));
    return { puerto: servidor.address().port, cerrar };
}

// El modo de laboratorio únicamente admite nombres de prueba y claves efímeras.
async function iniciarEntrada({ dominio, jwks, ...config }) {
    if (dominio !== 'admicash.test' || !Array.isArray(jwks?.keys) || !jwks.keys.length
        || jwks.keys.some(k => k?.kty !== 'RSA' || 'd' in k || !k.kid || !k.n || !k.e)) {
        throw new Error('Configuración de ensayo no válida.');
    }
    return escuchar('panel.admicash.test', 0, prepararVerificador(config, createLocalJWKSet(jwks)));
}

// Un solo parámetro privado, sin opciones para abrir otros puertos, hosts o destinos.
async function iniciarSonda(texto) {
    let config;
    try {
        config = JSON.parse(texto);
    } catch {
        throw new Error('Falta la configuración privada de la sonda.');
    }
    if (!config || Object.keys(config).sort().join(',') !== 'audiencia,equipo,titular,vence'
        || !Number.isSafeInteger(config.vence)) {
        throw new Error('Configuración privada de la sonda no válida.');
    }
    const vence = config.vence * 1000;
    const duracion = vence - Date.now();
    if (duracion <= 0 || duracion > VENTANA_MAXIMA) throw new Error('Ventana de ensayo no válida.');
    return escuchar('panel.admicash.com', PUERTO_SONDA, prepararVerificador(config), vence);
}

if (require.main === module) {
    const inicio = iniciarSonda(process.env.PANEL_SONDA_CONFIG);
    delete process.env.PANEL_SONDA_CONFIG;
    inicio.then(({ cerrar }) => {
        process.once('SIGTERM', cerrar);
        process.once('SIGINT', cerrar);
    }).catch(() => {
        console.error('No se pudo iniciar la sonda del panel.');
        process.exitCode = 1;
    });
}

module.exports = { iniciarEntrada, iniciarSonda };
