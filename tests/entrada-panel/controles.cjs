// D03. El lanzador carga el caso en memoria en la imagen exacta, sin salida a Internet.
const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const { createSecureContext } = require('node:tls');
const { readFileSync } = require('node:fs');
const { networkInterfaces } = require('node:os');
const { randomBytes, randomUUID } = require('node:crypto');
const { setTimeout: esperar } = require('node:timers/promises');
const { generateSync } = require('otplib');
const { SignJWT, generateKeyPair, exportJWK } = require('jose');
const { iniciar } = require('/app/deploy/panel/temporal.cjs');
const { node: acciones } = require('/app/.next/server/server-reference-manifest.json');
const host = 'panel.admicash.com';
const origen = 'https://' + host;
const nombre = '__Host-admicash_panel';
const secreto = () => randomBytes(32).toString('hex');

async function accesoSimulado(t, acceso) {
    const kid = randomUUID();
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const clave = { ...await exportJWK(publicKey), kid, alg: 'RS256', use: 'sig' };
    const emisor = 'https://ensayo.cloudflareaccess.com';
    t.mock.method(globalThis, 'fetch', async url => {
        assert.ok(String(url) === emisor + '/cdn-cgi/access/certs');
        return Response.json({ keys: [clave] });
    });
    return new SignJWT({ type: 'app', email: acceso.titular })
        .setProtectedHeader({ alg: 'RS256', kid }).setIssuer(emisor).setSubject(randomUUID())
        .setAudience([acceso.audiencia]).setIssuedAt().setNotBefore('0s')
        .setExpirationTime(acceso.vence).sign(privateKey);
}

function recibirCookie(cadena, jar) {
    const [par, ...atributos] = cadena.split(';').map(x => x.trim());
    const [clave, valor] = par.split('=');
    assert.ok([nombre, nombre + '_intento', nombre + '_reto'].includes(clave));
    const marcas = atributos.map(x => x.toLowerCase());
    for (const marca of ['httponly', 'secure', 'samesite=strict', 'path=/']) assert.ok(marcas.includes(marca));
    assert.ok(!marcas.some(x => x.startsWith('domain=')));
    if (valor) {
        assert.ok(/^[0-9a-f]{64}$/.test(valor));
        jar.set(clave, valor);
    } else {
        assert.ok(marcas.includes('max-age=0'));
        jar.delete(clave);
    }
}

function cliente(ca, token) {
    const secureContext = createSecureContext({ ca });
    const jar = new Map();
    async function pedir(headers = {}, cuerpo) {
        const cookie = [...jar].map(([k, v]) => k + '=' + v).join('; ');
        const respuesta = await new Promise((resolve, reject) => {
            const req = https.request({
                hostname: '127.0.0.1', servername: host, port: 8443, secureContext, rejectUnauthorized: true,
                path: '/plataforma', method: cuerpo ? 'POST' : 'GET', agent: false,
                headers: { host, cookie, 'x-forwarded-proto': 'https', 'cf-access-jwt-assertion': token, ...headers }
            }, res => {
                let texto = '';
                const tls = res.socket.authorized && ['TLSv1.2', 'TLSv1.3'].includes(res.socket.getProtocol());
                res.setEncoding('utf8');
                res.on('data', trozo => { texto += trozo; });
                res.on('error', reject);
                res.on('end', () => resolve({ estado: res.statusCode, h: res.headers, texto, tls }));
            });
            req.setTimeout(12000, () => req.destroy(new Error('Tiempo excedido')));
            req.on('error', reject);
            req.end(cuerpo);
        });
        const { h, texto, tls } = respuesta;
        const cache = (h['cache-control'] || '').toLowerCase().split(',').map(x => x.trim());
        assert.ok(tls && cache.includes('no-store') && cache.includes('private') && !cache.includes('public'));
        assert.ok(!h['x-panel-ingress'] && !h['cf-access-jwt-assertion']);
        const protegidos = [token, ...jar.values()];
        for (const c of h['set-cookie'] || []) recibirCookie(c, jar);
        for (const valor of [...protegidos, ...jar.values()]) assert.ok(!texto.includes(valor));
        return respuesta;
    }

    async function accion(operacion, datos, cabeceras = {}, rechazoExterior = false) {
        const ids = Object.keys(acciones).filter(id => acciones[id].exportedName === operacion + 'Plataforma');
        assert.equal(ids.length, 1);
        const r = await pedir({ origin: origen, 'next-action': ids[0], accept: 'text/x-component',
            'content-type': 'text/plain;charset=UTF-8', ...cabeceras }, JSON.stringify(datos ? [datos] : []));
        if (rechazoExterior) {
            assert.equal(r.estado, 403);
            assert.ok(!r.h['set-cookie']);
            return;
        }
        assert.equal(r.estado, 200);
        const linea = r.texto.split('\n').find(l => /^[a-f0-9]+:\{"ok":/.test(l));
        assert.ok(linea);
        return JSON.parse(linea.slice(linea.indexOf(':') + 1));
    }
    return { pedir, accion, jar };
}

test('D03 · HTTPS, cabecera privada, origen, CSRF, cookies y caché del panel', { timeout: 110000 }, async t => {
    assert.deepEqual(Object.keys(networkInterfaces()), ['lo']);
    const pem = readFileSync('/tmp/material', 'utf8');
    const corte = pem.indexOf('-----BEGIN CERTIFICATE-----');
    assert.ok(corte > 0);
    const acceso = { equipo: 'ensayo', titular: 'titular@example.invalid', audiencia: secreto(),
        vence: Math.floor(Date.now() / 1000) + 240 };
    const datos = { acceso, certificado: pem.slice(corte), clave: pem.slice(0, corte),
        invitacion: secreto(), password: secreto() };
    const token = await accesoSimulado(t, acceso);
    const a = cliente(datos.certificado, token);
    const b = cliente(datos.certificado, token);
    const credenciales = { usuario: 'titular-ensayo', password: datos.password };
    const declarada = { 'x-panel-ingress': secreto() };
    let paso = 'arranque';
    const correcta = async (op, entrada) => {
        const r = await a.accion(op, entrada, declarada);
        assert.ok(r.ok);
        return r.data;
    };
    try {
        const servidor = await iniciar(datos);
        t.after(async () => { await servidor.cerrar(); assert.equal(await servidor.finProceso, 0); });
        let listo = false;
        for (let i = 0; i < 60; i++) {
            const r = await a.pedir();
            if ([502, 503].includes(r.estado)) { await esperar(200); continue; }
            listo = r.estado === 200 && r.texto.includes('Ingreso privado');
            break;
        }
        assert.ok(listo);
        paso = 'transporte';
        for (const valor of ['http', 'https, https', '']) {
            assert.equal((await a.pedir({ 'x-forwarded-proto': valor })).estado, 403);
        }
        assert.equal((await a.pedir({ ...declarada, 'cf-access-jwt-assertion': '' })).estado, 403);
        const hermano = { origin: 'https://comercio.admicash.com' };
        await a.accion('prepararIngreso', null, hermano, true);
        paso = 'intento';
        const inicio = await correcta('prepararIngreso');
        assert.ok(a.jar.has(nombre + '_intento') && !a.jar.has(nombre));
        const otro = await b.accion('prepararIngreso');
        assert.ok(otro.ok && otro.data.csrf !== inicio.csrf);
        const alta = { ...credenciales, invitacion: datos.invitacion };
        for (const csrf of [undefined, otro.data.csrf]) {
            const r = await a.accion('inscribir', { ...alta, csrf });
            assert.ok(!r.ok && r.status === 403 && !a.jar.has(nombre + '_reto'));
        }
        const inicial = await correcta('inscribir', { ...alta, csrf: inicio.csrf });
        assert.ok(a.jar.has(nombre + '_reto') && !a.jar.has(nombre + '_intento'));
        t.diagnostic('HTTPS comprobado. Protocolo incorrecto, origen hermano y CSRF de otro intento rechazados.');

        paso = 'factor';
        const resto = Date.now() % 30000;
        if (resto > 26000) await esperar(30200 - resto);
        const primerPaso = Math.floor(Date.now() / 30000);
        const altaConfirmada = await correcta('confirmarInscripcion', {
            csrf: inicial.csrf, codigo: generateSync({ secret: inicial.semilla })
        });
        assert.ok(altaConfirmada.codigos.length === 8 && !a.jar.size);
        const intento = await correcta('prepararIngreso');
        const reto = await correcta('iniciarSesion', { ...credenciales, csrf: intento.csrf });
        if (Math.floor(Date.now() / 30000) === primerPaso) await esperar(30200 - Date.now() % 30000);
        const sesion = await correcta('verificarFactor', {
            csrf: reto.csrf, codigo: generateSync({ secret: inicial.semilla })
        });
        const anterior = a.jar.get(nombre);
        assert.ok(anterior && a.jar.size === 1);
        paso = 'sesión';
        const activa = async () => {
            const r = await a.pedir(declarada);
            assert.ok(r.estado === 200 && r.texto.includes('Panel central de administración de negocios'));
            assert.ok(!r.texto.includes(declarada['x-panel-ingress']) && a.jar.get(nombre) === anterior);
        };
        await activa();
        const cierre = { csrf: sesion.csrf };
        await a.accion('cerrarSesion', cierre, hermano, true);
        await activa();
        const denegada = await a.accion('cerrarSesion', { csrf: reto.csrf });
        assert.ok(!denegada.ok && denegada.status === 403);
        await activa();
        await correcta('cerrarSesion', cierre);
        assert.ok(!a.jar.size);
        // Distinguir la revocación en el servidor del borrado local de la cookie.
        const previa = cliente(datos.certificado, token);
        previa.jar.set(nombre, anterior);
        for (const navegador of [a, previa]) {
            const despues = await navegador.pedir();
            assert.ok(despues.estado === 200 && despues.texto.includes('Ingreso privado'));
            assert.ok(!despues.texto.includes('Panel central de administración de negocios'));
        }
        t.diagnostic('Cabecera sustituida, cookies privadas y sin caché. Tras el cierre válido se rechazó la sesión anterior.');
    } catch (e) {
        // Nunca mostrar la solicitud, las cookies, el cuerpo ni los argumentos de una acción.
        const linea = e.stack?.match(/controles\.cjs:(\d+):/)?.[1];
        const estado = Number.isInteger(e.actual) ? e.actual : '';
        throw Error([paso, linea, estado].join(' '));
    }
});
