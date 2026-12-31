// Requiere el laboratorio en memoria de probar-persistente.sh. Todo el material
// de acceso es ficticio y se renueva en cada ejecución del laboratorio.
'use strict';
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { randomUUID, createHash, X509Certificate } = require('node:crypto');
const { setTimeout: esperar } = require('node:timers/promises');
const https = require('node:https');
const { connect } = require('node:net');
const { once } = require('node:events');
const { chromium } = require('playwright');
const { generateKeyPair, exportJWK, SignJWT } = require('jose');
const { iniciarPanel, nuevaApertura } = require('../../deploy/panel/ventana.cjs');

const host = 'panel.admicash.test';
const origen = 'https://' + host;
const ruta = origen + '/plataforma';
const ingreso = p => p.getByRole('main').getByRole('heading', { name: 'Ingreso privado', exact: true });
const privadas = () => readdirSync('/tmp').filter(n => n.startsWith('admicash-ventana-'));
const paso = () => Math.floor(Date.now() / 30000);

async function preparar() {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const kid = randomUUID();
    const acceso = { equipo: 'ensayo', audiencia: 'a'.repeat(64), titular: 'local@example.invalid',
        dominio: 'admicash.test', jwks: { keys: [{ ...await exportJWK(publicKey), kid, alg: 'RS256' }] } };
    const token = await new SignJWT({ type: 'app', email: acceso.titular })
        .setProtectedHeader({ alg: 'RS256', kid }).setIssuer('https://ensayo.cloudflareaccess.com')
        .setSubject(randomUUID()).setAudience(acceso.audiencia).setIssuedAt().setNotBefore('0s')
        .setExpirationTime('5m').sign(privateKey);
    const certificado = readFileSync('/lab/panel.crt', 'utf8');
    const tls = { certificado, clave: readFileSync('/lab/panel.key', 'utf8'), ca: certificado };
    const spki = new X509Certificate(certificado).publicKey.export({ type: 'spki', format: 'der' });
    const huella = createHash('sha256').update(spki).digest('base64');
    const headers = { 'x-forwarded-proto': 'https', 'cf-access-jwt-assertion': token };
    return { acceso, headers, huella, tls };
}

function solicitar(ca, path, headers = {}) {
    return new Promise((resolve, reject) => {
        const req = https.get({ hostname: '127.0.0.1', port: 8443, path, ca, servername: host,
            headers: { host, 'x-forwarded-proto': 'https', ...headers }, agent: false, timeout: 3000 }, res => {
            res.resume();
            resolve(res.statusCode);
        });
        req.on('error', reject);
        req.on('timeout', () => req.destroy());
    });
}

async function probarNavegador(t, { datos, db, acceso, codigo }) {
    const { acceso: borde, headers, huella, tls } = await preparar();
    function opciones(segundos) {
        const inicio = Math.floor(Date.now() / 1000);
        const { vence } = nuevaApertura(inicio, String(inicio + segundos + 120));
        return { ...datos, acceso: borde, tls, vence };
    }
    let anterior = paso(), cookies, eventos = 0;
    const browser = await chromium.launch({ args: [
        '--host-resolver-rules=MAP ' + host + ' 127.0.0.1:8443',
        '--ignore-certificate-errors-spki-list=' + huella
    ] });
    t.after(() => browser.close());
    await t.test('Una clave TLS ajena impide abrir y no deja material temporal', async () => {
        await assert.rejects(iniciarPanel({ ...opciones(90), tls: { ...tls, clave: readFileSync('/lab/otra.key') } }));
        assert.deepEqual(privadas(), []);
        await assert.rejects(solicitar(tls.ca, '/'), { code: 'ECONNREFUSED' });
    });
    // Dato sintético previo a ambas aperturas. La prueba de acciones cubre
    // la creación, renovación y reactivación con el rol limitado.
    await db.query(`INSERT INTO plataforma_vigencia_manual
        (tenant_id, revision, operacion_id, tipo, vence_el, dia_ancla, suspendida)
        VALUES ($1, 1, $2, 'fijar_fecha', '2020-01-01', 1, false)`, [datos.contrato.cafeteria, randomUUID()]);
    for (const n of [1, 2]) {
        const motivo = n === 1 ? 'manual' : 'vencimiento';
        await t.test('Apertura HTTPS ' + n + ' con Chromium, dos negocios y cierre por ' + motivo, async () => {
            const ctx = await browser.newContext();
            await ctx.route(origen + '/**', r => r.continue({ headers: { ...r.request().headers(), ...headers } }));
            const pagina = await ctx.newPage();
            pagina.setDefaultTimeout(12000);
            const fallos = [];
            pagina.on('response', r => {
                if (r.status() >= 400) fallos.push(r.request().resourceType() + '-' + r.status());
                if (r.request().method() === 'POST') fallos.push('post-' + r.status());
            });
            pagina.on('pageerror', () => fallos.push('javascript'));
            pagina.on('requestfailed', r => fallos.push('red-' + r.resourceType()));
            const v = await iniciarPanel(opciones(90));
            try {
                assert.equal(await solicitar(tls.ca, '/', headers), 307);
                await assert.rejects(iniciarPanel(opciones(90)), /denegado/);
                assert.equal(await solicitar(tls.ca, '/plataforma'), 403);
                assert.equal(await solicitar(tls.ca, '/caja/pos', headers), 404);
                assert.equal(await solicitar(tls.ca, '/admin', headers), 404);
                assert.equal(await solicitar(tls.ca, '/plataforma/auditoria', headers), 404);
                if (cookies) await ctx.addCookies(cookies);
                const r = await pagina.goto(origen);
                assert.equal(r.status(), 200);
                assert.equal(pagina.url(), ruta);
                await ingreso(pagina).waitFor();
                assert.ok(await pagina.evaluate(() => navigator.onLine));
                const principal = pagina.getByRole('main');
                const formulario = principal.locator('form:visible fieldset:enabled');
                await formulario.getByLabel('Usuario', { exact: true }).fill(acceso.usuario);
                const clave = formulario.getByLabel('Contraseña', { exact: true });
                await clave.fill(acceso.password);
                await clave.press('Enter');
                const campo = formulario.getByLabel('Código del autenticador', { exact: true });
                await campo.waitFor();
                // Sin cambiar el reloj ni reutilizar el código de la inscripción.
                while (paso() <= anterior || Date.now() % 30000 > 26000) await esperar(250);
                anterior = paso();
                await campo.fill(codigo());
                await campo.press('Enter');
                await principal.getByText(/cafeter[ií]a/i).first().waitFor();
                await principal.getByText(/tres ?aromas/i).first().waitFor();
                cookies = (await ctx.cookies()).filter(c => c.name === '__Host-admicash_panel');
                assert.ok(cookies.length === 1 && cookies[0].secure && cookies[0].httpOnly && cookies[0].sameSite === 'Strict');
                const { rows: [rastro] } = await db.query(`SELECT count(*)::int AS total
                    FROM plataforma_eventos WHERE operacion='negocios.leer' AND resultado='aceptado'`);
                assert.ok(rastro.total > eventos);
                eventos = rastro.total;
                // Mantener la sesión viva. La segunda apertura presenta la cookie anterior.
                if (n === 1) await v.cerrar();
                assert.equal(await v.fin, motivo);
            } catch (e) {
                const controles = await pagina.locator('fieldset:disabled').count().catch(() => -1);
                fallos.push('formularios-' + await pagina.locator('form:visible fieldset:enabled').count().catch(() => -1));
                fallos.push('scripts-' + await pagina.locator('script[src]').count().catch(() => -1));
                const aviso = await pagina.getByRole('alert').count().catch(() => -1);
                const eventos = await db.query(`SELECT resultado, motivo FROM plataforma_eventos
                    WHERE operacion='ingreso' ORDER BY instante DESC LIMIT 1`);
                const ultimo = eventos.rows[0];
                fallos.push(!ultimo ? 'sin-ingreso' : ultimo.resultado === 'aceptado' ? 'aceptado' :
                    ultimo.motivo === 'prueba' ? 'csrf' : 'rechazado');
                fallos.push('campos-' + await pagina.locator('input[name=codigo]').count().catch(() => -1));
                fallos.push('cookies-' + (await ctx.cookies()).length);
                if (await pagina.getByText(/No se pudo confirmar/).count()) fallos.push('servicio');
                if (await pagina.getByText(/No se pudo verificar/).count()) fallos.push('credencial');
                const tipo = /strict mode violation/.test(e.message) ? 'selector' : 'flujo';
                console.log('VENTANA', n, tipo, 'deshabilitado', controles, 'alertas', aviso, ...fallos.slice(0, 8));
                throw e;
            } finally {
                await v.cerrar();
                await ctx.close();
            }
            assert.ok(!v.vigente());
            const { rows: [estado] } = await db.query(`SELECT
                NOT EXISTS (SELECT FROM plataforma_sesiones WHERE revocada_en IS NULL) AS cerrada,
                (SELECT count(*) = 1 AND bool_and(tenant_id = $1 AND vence_el = '2020-01-01'
                    AND revision = 1 AND NOT suspendida) FROM plataforma_vigencia_manual) AS conserva`,
            [datos.contrato.cafeteria]);
            assert.ok(estado.cerrada && estado.conserva);
            await assert.rejects(solicitar(tls.ca, '/plataforma', headers), { code: 'ECONNREFUSED' });
            const web = connect(3001, '127.0.0.1');
            try { await assert.rejects(once(web, 'connect'), { code: 'ECONNREFUSED' }); }
            finally { web.destroy(); }
            assert.deepEqual(privadas(), []);
        });
    }
}
module.exports = { probarNavegador };
