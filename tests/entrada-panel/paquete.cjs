// El lanzador suministra este caso por stdin. No se instala en la imagen.
const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const { createSecureContext } = require('node:tls');
const { readFileSync } = require('node:fs');
const { randomBytes, randomUUID } = require('node:crypto');
const { setTimeout: esperar } = require('node:timers/promises');
const { generateSync } = require('otplib');
const { SignJWT, exportJWK, generateKeyPair } = require('jose');
const { iniciar } = require('/app/deploy/panel/temporal.cjs');
const { node: acciones } = require('/app/.next/server/server-reference-manifest.json');
const host = 'panel.admicash.com';
const origen = 'https://' + host;
const secreto = () => randomBytes(32).toString('hex');

async function borde(t, acceso) {
    const kid = randomUUID();
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const clave = { ...await exportJWK(publicKey), kid, alg: 'RS256', use: 'sig' };
    t.mock.method(globalThis, 'fetch', async url => {
        assert.equal(String(url), 'https://ensayo.cloudflareaccess.com/cdn-cgi/access/certs');
        return Response.json({ keys: [clave] });
    });
    return new SignJWT({ type: 'app', email: acceso.titular })
        .setIssuer('https://ensayo.cloudflareaccess.com').setSubject(randomUUID())
        .setAudience([acceso.audiencia]).setProtectedHeader({ alg: 'RS256', kid })
        .setIssuedAt().setNotBefore('0s').setExpirationTime(acceso.vence).sign(privateKey);
}

function navegador(ca, token) {
    const secureContext = createSecureContext({ ca });
    const cookies = new Map();
    function pedir(path, headers = {}, cuerpo) {
        const cookie = [...cookies].map(([k, v]) => k + '=' + v).join('; ');
        return new Promise((resolve, reject) => {
            const req = https.request({
                hostname: '127.0.0.1', port: 8443, servername: host, secureContext, path, agent: false,
                rejectUnauthorized: true, method: cuerpo ? 'POST' : 'GET',
                headers: { host, cookie, 'x-forwarded-proto': 'https', 'cf-access-jwt-assertion': token, ...headers }
            }, res => {
                let texto = '';
                res.setEncoding('utf8');
                res.on('data', parte => { texto += parte; });
                res.on('end', () => resolve({ texto, estado: res.statusCode, h: res.headers }));
                res.on('error', reject);
            });
            req.setTimeout(12000, () => req.destroy(new Error('Tiempo de lectura')));
            req.on('error', reject);
            req.end(cuerpo);
        });
    }
    async function accion(nombre, dato) {
        const ids = Object.keys(acciones).filter(id => acciones[id].exportedName === nombre + 'Plataforma');
        assert.equal(ids.length, 1, nombre);
        const res = await pedir('/plataforma', {
            origin: origen, 'next-action': ids[0], accept: 'text/x-component',
            'content-type': 'text/plain;charset=UTF-8'
        }, JSON.stringify(dato ? [dato] : []));
        assert.equal(res.estado, 200, nombre);
        assert.ok(res.h['cache-control']?.includes('no-store') && !res.h['x-panel-ingress']);
        for (const c of res.h['set-cookie'] || []) {
            const [k, v] = c.split(';')[0].split('=');
            assert.ok(k.startsWith('__Host-admicash_panel') && /; Secure/i.test(c)
                && /; HttpOnly/i.test(c) && /; SameSite=Strict/i.test(c) && !/; Domain/i.test(c));
            if (v) cookies.set(k, v);
            else cookies.delete(k);
        }
        const linea = res.texto.split('\n').find(l => /^[a-f0-9]+:\{"ok":/.test(l));
        if (!linea) throw Error('Sin resultado de la acción ' + nombre);
        return JSON.parse(linea.slice(linea.indexOf(':') + 1));
    }
    return { pedir, accion, sesion: () => cookies.get('__Host-admicash_panel') };
}

test('Paquete temporal · reserva, alta privada, segundo factor, recuperación y revocación', { timeout: 145000 }, async t => {
    assert.deepEqual(Object.keys(require('node:os').networkInterfaces()), ['lo']);
    const pem = readFileSync('/tmp/material', 'utf8');
    const indice = pem.indexOf('-----BEGIN CERTIFICATE-----');
    assert.ok(indice > 0);
    const certificado = pem.slice(indice);
    const acceso = { equipo: 'ensayo', titular: 'titular@example.invalid', audiencia: secreto(),
        vence: Math.floor(Date.now() / 1000) + 240 };
    const datos = { acceso, certificado, clave: pem.slice(0, indice), password: secreto(), invitacion: secreto() };
    const token = await borde(t, acceso);
    await assert.rejects(iniciar({ ...datos, acceso: { ...acceso, vence: 1 } }), /Configuración/);
    await assert.rejects(iniciar({ ...datos, password: [datos.password] }), /Configuración/);
    await assert.rejects(iniciar({ ...datos, invitacion: datos.password }), /Configuración/);
    let paso = 'arranque';
    try {
        const servidor = await iniciar(datos);
        t.after(async () => { await servidor.cerrar(); assert.equal(await servidor.finProceso, 0); });
        const a = navegador(certificado, token);
        const b = navegador(certificado, token);
        paso = 'origen';
        assert.equal((await a.pedir('/caja/pos')).estado, 404);
        assert.equal((await a.pedir('/admin')).estado, 404);
        assert.equal((await a.pedir('/plataforma', { 'x-forwarded-proto': 'http' })).estado, 403);
        assert.equal((await a.pedir('/plataforma', { 'cf-access-jwt-assertion': '' })).estado, 403);
        let listo;
        for (let n = 0; n < 60; n++) {
            const r = await a.pedir('/plataforma');
            if (r.estado === 200 && r.texto.includes('Ingreso privado')) { listo = true; break; }
            if (![502, 503].includes(r.estado)) throw Error('Ingreso ' + r.estado);
            await esperar(200);
        }
        assert.ok(listo);
        t.diagnostic('Nombres reservados, ingreso aislado y cierre de rutas POS correctos.');
        const correcto = async (cliente, nombre, dato) => {
            paso = nombre;
            const r = await cliente.accion(nombre, dato);
            if (!r.ok) assert.fail('Acción rechazada ' + r.status);
            return r.data;
        };
        async function primerPaso(cliente, alta = false) {
            const { csrf } = await correcto(cliente, 'prepararIngreso');
            return correcto(cliente, alta ? 'inscribir' : 'iniciarSesion', {
                usuario: 'titular-ensayo', password: datos.password, csrf,
                ...(alta ? { invitacion: datos.invitacion } : {})
            });
        }
        let periodo;
        async function codigo(secret) {
            const ahora = Date.now();
            if (periodo === Math.floor(ahora / 30000) || ahora % 30000 > 26000) await esperar(30200 - ahora % 30000);
            periodo = Math.floor(Date.now() / 30000);
            return generateSync({ secret });
        }
        const inicial = await primerPaso(a, true);
        const { codigos } = await correcto(a, 'confirmarInscripcion',
            { csrf: inicial.csrf, codigo: await codigo(inicial.semilla) });
        assert.ok(codigos.length === 8 && !a.sesion());
        const reto = await primerPaso(a);
        await correcto(a, 'verificarFactor', { csrf: reto.csrf, codigo: await codigo(inicial.semilla) });
        assert.ok(a.sesion());
        assert.ok((await a.pedir('/plataforma')).texto.includes('Panel central de administración de negocios'));
        t.diagnostic('Inscripción e ingreso con dos intervalos distintos correctos.');
        const entrada = await primerPaso(b);
        const cambio = await correcto(b, 'recuperar', { csrf: entrada.csrf, codigo: codigos[0] });
        assert.ok(cambio.semilla && cambio.semilla !== inicial.semilla && !b.sesion());
        assert.ok((await a.pedir('/plataforma')).texto.includes('Ingreso privado'));
        const nuevas = await correcto(b, 'confirmarInscripcion',
            { csrf: cambio.csrf, codigo: await codigo(cambio.semilla) });
        assert.ok(!b.sesion() && nuevas.codigos.length === 8 && nuevas.codigos.every(x => !codigos.includes(x)));
        const nuevo = await primerPaso(b);
        for (const viejo of codigos.slice(0, 2)) {
            const replay = await b.accion('recuperar', { csrf: nuevo.csrf, codigo: viejo });
            assert.ok(!replay.ok && replay.status === 401 && !b.sesion());
        }
        const sesion = await correcto(b, 'verificarFactor', { csrf: nuevo.csrf, codigo: await codigo(cambio.semilla) });
        assert.ok(b.sesion());
        await correcto(b, 'cerrarSesion', { csrf: sesion.csrf });
        assert.ok(!b.sesion() && (await a.pedir('/plataforma')).texto.includes('Ingreso privado'));
        t.diagnostic('Reserva consumida, otras reservas invalidadas, sesión revocada, nuevo MFA y salida correctos.');
    } catch (err) {
        // Nunca propagar cuerpos, credenciales, cookies ni configuraciones generadas al informe.
        const linea = err.stack?.match(/paquete\.cjs:(\d+):/)?.[1];
        const tipo = /^[A-Z0-9_]{3,36}$/.test(err.code) ? err.code : err.name;
        const estado = Number.isInteger(err.actual) ? err.actual : '';
        throw Error([paso, tipo, linea, estado].join(' '));
    }
});
