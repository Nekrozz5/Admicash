// Solo en el espacio de red y memoria de probar-persistente.sh.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { networkInterfaces, userInfo } = require('node:os');
const { createServer, get } = require('node:http');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const { generateSync } = require('otplib');
const { Client } = require('pg');
const { exportJWK, generateKeyPair, SignJWT } = require('jose');
const { iniciarEntrada } = require('../../deploy/panel/entrada.cjs');
const { consultar } = require('./nginx.cjs');
const { abrirVentana, plazosApertura } = require('../../deploy/panel/persistente.cjs');
const { obtenerPool, cerrarPoolsPostgres, enTransaccionPostgres } = require('../../database/postgres');
const { ejecutarMigracionesControl, ejecutarMigracionesPlataforma, migrarVigenciaManual } = require('../../database/migraciones-control');
const { planRol } = require('../../scripts/rol-panel');
const pos = require('../../deploy/panel/rol-pos.cjs');
const { aleatorio } = require('../../server/lib/sesion-plataforma');
const { prepararAltaPrivada } = require('../../server/repositories/identidad-plataforma.repo');
const identidad = require('../../server/actions/identidad-plataforma.actions.js');
const { consultarPanelTitularAction: listar, listarAuditoriaPlataforma: historial } =
    require('../../server/actions/plataforma.actions.js');
const { consultarVigenciaManualAction: consultarVigencia, cambiarVigenciaManualAction: cambiar } =
    require('../../server/actions/vigencia-manual.actions.js');
const planes = require('../../server/repositories/planes.repo');

const origen = 'https://panel.admicash.test';
const local = process.env.POS_PANEL_CLUSTER_EFIMERO === '/lab/db';
const en = segundos => Math.floor(Date.now() / 1000) + segundos;

async function entradaLocal() {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const kid = randomUUID();
    const config = {
        dominio: 'admicash.test', titular: 'local@example.invalid', equipo: 'ensayo', audiencia: aleatorio(),
        jwks: { keys: [{ ...await exportJWK(publicKey), kid, alg: 'RS256', use: 'sig' }] }
    };
    const token = await new SignJWT({
        iss: 'https://ensayo.cloudflareaccess.com', aud: config.audiencia, sub: randomUUID(), type: 'app',
        email: config.titular, iat: en(0), nbf: en(-5), exp: en(120)
    }).setProtectedHeader({ alg: 'RS256', kid }).sign(privateKey);
    let sonda, conector, puerto;
    return {
        async abrir({ signal }) {
            sonda = await iniciarEntrada(config);
            if (signal.aborted) return sonda.cerrar();
            // Conector sintético. Solo reenvía al verificador de esta apertura.
            conector = createServer((req, res) => {
                get({ hostname: '127.0.0.1', port: sonda.puerto, path: '/verificar-entrada',
                    headers: req.headers, agent: false }, respuesta => {
                    res.writeHead(respuesta.statusCode);
                    respuesta.pipe(res);
                }).on('error', () => res.writeHead(503).end());
            });
            conector.listen(0, '127.0.0.1');
            await once(conector, 'listening');
            puerto = conector.address().port;
        },
        async cerrar() {
            if (conector?.listening) {
                await new Promise(resolve => {
                    conector.close(resolve);
                    conector.closeAllConnections();
                });
            }
            await sonda?.cerrar();
        },
        consultar(conFirma = true, directo = false) {
            const headers = { host: 'panel.admicash.test', 'x-forwarded-proto': 'https' };
            if (conFirma) headers['cf-access-jwt-assertion'] = token;
            return consultar({ host: '127.0.0.1', port: directo ? sonda.puerto : puerto, path: '/verificar-entrada', headers });
        }
    };
}

async function instalar() {
    assert.ok(local && process.env.NODE_ENV === 'test' && process.cwd() === '/lab/app');
    assert.match(readFileSync('/proc/self/mountinfo', 'utf8'), / \/lab .* - tmpfs /);
    for (const [nombre, interfaces] of Object.entries(networkInterfaces())) {
        assert.ok(interfaces.every(i => i.internal || (process.env.POS_PANEL_NAVEGADOR === '1'
            && nombre === 'lab0' && (i.address === '192.0.2.2' || i.address.startsWith('fe80:')))));
    }
    assert.equal(readFileSync('/etc/hosts', 'utf8').trim(), '127.0.0.1 localhost control.admicash.test');
    const socket = '?host=/lab/socket&port=5432&user=' + encodeURIComponent(userInfo().username);
    const admin = obtenerPool('postgresql:///postgres' + socket);
    const { rows: [r] } = await admin.query(`SELECT current_setting('data_directory') = '/lab/db'
        AND inet_server_addr() IS NULL AND current_setting('listen_addresses') = '127.0.0.1'
        AND current_setting('unix_socket_directories') = '/lab/socket'
        AND NOT EXISTS (SELECT FROM pg_database WHERE NOT datistemplate AND datname <> 'postgres')
        AS nuevo`);
    assert.ok(r.nuevo);
    await admin.query('CREATE DATABASE control_plane TEMPLATE template0');
    const control = 'postgresql:///control_plane' + socket;
    const claves = { PANEL_SESSION_KEY: aleatorio(), PANEL_TOTP_KEY_V1: aleatorio() };
    Object.assign(process.env, claves, {
        CONTROL_DATABASE_URL: control, PANEL_HABILITADO: 'false', TRUST_PROXY: 'true',
        PANEL_ORIGEN: origen, TENANT_HOST_SUFFIX: 'admicash.test', TENANCY_MODE: 'AWS_MULTI_TENANT',
        SESSION_SECRET: aleatorio(), PANEL_PROXY_SECRET: aleatorio()
    });
    await ejecutarMigracionesControl();
    // Las tablas de soporte pueden existir, pero la web no debe poder leerlas.
    await ejecutarMigracionesPlataforma({ soporte: true });
    await migrarVigenciaManual();
    // Cada arranque descarta incluso las conexiones usadas en la preparación.
    const db = { query: (...args) => obtenerPool(control).query(...args) };
    const contrato = {
        host: 'control.admicash.test', cafeteria: randomUUID(), tresaromas: randomUUID(), archivo: randomUUID(),
        huella: createHash('sha256').update(Buffer.from(claves.PANEL_SESSION_KEY + claves.PANEL_TOTP_KEY_V1, 'hex')).digest('hex')
    };
    await db.query(`INSERT INTO control_tenants (tenant_id,nombre,slug,database_name,estado,schema_version)
        VALUES ($1,'Cafetería','cafeteria','uno','activo',30),
               ($2,'Tres Aromas','tresaromas','dos','activo',30),
               ($3,'Archivo','verificacion-rds','retirada','archivado',11)`,
    [contrato.cafeteria, contrato.tresaromas, contrato.archivo]);
    await db.query('REVOKE TEMPORARY ON DATABASE control_plane FROM PUBLIC; REVOKE CREATE ON SCHEMA public FROM PUBLIC');
    const clave = aleatorio();
    // Solo en el clúster efímero. La clave hexadecimal se genera en este proceso.
    await db.query(planRol({ vigenciaManual: true }).replace(' LOGIN ', " LOGIN PASSWORD '" + clave + "' "));
    await enTransaccionPostgres(obtenerPool(control), c => c.query(pos.plan({ vigenciaManual: true })));
    const acceso = { usuario: 'titular.local', password: aleatorio() };
    const invitacion = aleatorio();
    assert.ok(await prepararAltaPrivada({ ...acceso, origen, base: 'control_plane', invitacion }));
    contrato.titular = (await db.query('SELECT id FROM plataforma_identidad')).rows[0].id;
    const datos = {
        claves, contrato, ca: '/lab/tls.crt',
        url: 'postgresql://admicash_panel_web:' + clave + '@control.admicash.test/control_plane'
    };
    return { datos, db, invitacion, acceso };
}

// Simula únicamente la interfaz HTTP de Next. La contraseña, el factor, las
// sesiones y las acciones de directorio y vigencia usan el código de la web.
function navegador(t) {
    const jar = new Map();
    let csrf;
    t.mock.method(require('next/headers'), 'headers', async () => new Headers({
        host: 'panel.admicash.test', origin: enviar.origen, 'x-forwarded-proto': 'https',
        'x-panel-ingress': process.env.PANEL_PROXY_SECRET,
        cookie: [...jar].map(([k, v]) => k + '=' + v).join('; ')
    }));
    t.mock.method(require('next/headers'), 'cookies', async () => ({
        set(o) {
            assert.ok(o.secure && o.httpOnly && o.sameSite === 'strict');
            if (o.maxAge) jar.set(o.name, o.value);
            else jar.delete(o.name);
        }
    }));
    async function enviar(accion, campos = {}) {
        const r = await identidad[accion + 'Plataforma']({ ...campos, csrf });
        assert.ok(r.ok, accion);
        if (r.data?.csrf) csrf = r.data.csrf;
        return r.data;
    }
    enviar.origen = origen;
    return enviar;
}

test('Ventanas de panel contra el mismo control', { skip: !local && 'Requiere el laboratorio aislado' }, async t => {
    const original = process.env;
    process.env = { ...original };
    t.after(async () => {
        process.env = original;
        await cerrarPoolsPostgres();
    });
    const { datos, db, invitacion, acceso } = await instalar();
    const enviar = navegador(t);
    const padre = process.env;
    const entrada = await entradaLocal();
    let aperturas = 0, cierres = 0;
    const servicio = {
        async abrir({ web, vigente, signal }) {
            await cerrarPoolsPostgres();
            assert.ok(vigente() && !signal.aborted);
            assert.equal(web.PG_SSL, 'true');
            assert.equal(web.REPORTE_DIARIO_MODO, 'off');
            assert.equal(web.PANEL_HABILITADO, 'true');
            for (const k of ['DATABASE_URL', 'POSTGRES_TEST_URL', 'PANEL_INVENTARIO', 'PANEL_VENTANA',
                'PANEL_VENCE', 'TUNNEL_TOKEN']) assert.ok(!(k in web));
            await entrada.abrir({ signal });
            process.env = { ...web };
            aperturas++;
        },
        async cerrar() {
            await entrada.cerrar();
            process.env = padre;
            await cerrarPoolsPostgres();
            cierres++;
        }
    };
    async function denegar(cambio = {}) {
        let inicio = false;
        await assert.rejects(abrirVentana({ ...datos, vence: en(600), ...cambio }, {
            abrir() { inicio = true; }, cerrar() {}
        }), { message: 'Arranque del panel denegado.' });
        assert.ok(!inicio);
    }
    let semilla;
    const codigo = () => generateSync({ secret: semilla, epoch: Math.floor(Date.now() / 1000) });
    await t.test('Un titular pendiente requiere su alta privada por separado', async () => {
        await denegar();
        process.env.PANEL_HABILITADO = 'true';
        await enviar('prepararIngreso');
        ({ semilla } = await enviar('inscribir', { ...acceso, invitacion }));
        assert.equal((await enviar('confirmarInscripcion', { codigo: codigo() })).codigos.length, 8);
        process.env.PANEL_HABILITADO = 'false';
    });
    const estado = async () => (await db.query(`SELECT id, factor,
        (SELECT array_agg(resumen ORDER BY resumen) FROM plataforma_reservas
            WHERE invalidado_en IS NULL AND consumido_en IS NULL) AS reservas FROM plataforma_identidad`)).rows;
    const antes = await estado();
    const { cafeteria: a, tresaromas: b } = datos.contrato;
    const permisos = (await db.query('SELECT permisos FROM plataforma_identidad WHERE titular')).rows[0].permisos;
    assert.deepEqual(permisos.sort(), ['cambiar_password', 'cerrar', 'cerrar_todas', 'negocios.leer',
        'sesion', 'vigencia.gestionar', 'vigencia.leer']);
    if (process.env.POS_PANEL_NAVEGADOR === '1') {
        await require('./ventana.cjs').probarNavegador(t, { datos, db, acceso, codigo });
        assert.ok(JSON.stringify(antes) === JSON.stringify(await estado()));
        return;
    }
    await t.test('Rechaza plazos inválidos, otra clave, otro destino y TLS sin confianza', async () => {
        await denegar({ vence: en(-1) });
        await denegar({ vence: en(1682) });
        await denegar({ vence: en(1802) });
        for (const campo of Object.keys(datos.claves)) {
            await denegar({ claves: { ...datos.claves, [campo]: aleatorio() } });
        }
        await denegar({ url: datos.url + '?sslmode=disable' });
        await denegar({ url: datos.url.replace('control.admicash.test', 'otro.admicash.test') });
        await denegar({ ca: '/lab/otra.crt' });
    });
    await t.test('Rechaza privilegios excesivos, identidad ajena e inventario parcial o desvinculado', async () => {
        await db.query('GRANT UPDATE (estado) ON control_tenants TO admicash_panel_web');
        await denegar();
        await db.query('REVOKE UPDATE (estado) ON control_tenants FROM admicash_panel_web');
        await db.query('GRANT SELECT (id) ON plataforma_eventos TO admicash_panel_web');
        await denegar();
        await db.query('REVOKE SELECT (id) ON plataforma_eventos FROM admicash_panel_web');
        for (const ajeno of ['ajeno', 'auditoria.leer', 'negocios.crear', 'soporte.leer', 'planes.leer',
            'suscripciones.gestionar', 'cobros.leer']) {
            await db.query('UPDATE plataforma_identidad SET permisos=array_append(permisos,$1) WHERE titular', [ajeno]);
            await denegar();
            await db.query('UPDATE plataforma_identidad SET permisos=array_remove(permisos,$1) WHERE titular', [ajeno]);
        }
        await db.query("UPDATE plataforma_identidad SET permisos=array_remove(permisos,'vigencia.gestionar') WHERE titular");
        await denegar();
        await db.query('UPDATE plataforma_identidad SET permisos=$1 WHERE titular', [permisos]);
        for (const campo of ['titular', 'cafeteria', 'tresaromas', 'archivo']) {
            await denegar({ contrato: { ...datos.contrato, [campo]: randomUUID() } });
        }
        await db.query("UPDATE control_tenants SET registro_oid=0 WHERE estado='archivado'");
        await denegar();
        await db.query("UPDATE control_tenants SET registro_oid='control_tenants'::regclass::oid WHERE estado='archivado'");
        await db.query("UPDATE control_tenants SET schema_version=0 WHERE estado='archivado'");
        await denegar();
        await db.query("UPDATE control_tenants SET schema_version=11 WHERE estado='archivado'");
        await db.query("UPDATE control_tenants SET schema_version=29 WHERE slug='tresaromas'");
        await denegar();
        await db.query("UPDATE control_tenants SET schema_version=30 WHERE slug='tresaromas'");
    });
    await t.test('Una ventana exclusiva se cierra por plazo y libera el control', async () => {
        const entrada = await entradaLocal();
        const v = await abrirVentana({ ...datos, vence: en(3) }, entrada);
        try {
            await denegar();
            assert.ok(v.vigente());
            assert.equal((await entrada.consultar(false)).estado, 403);
            assert.equal((await entrada.consultar()).estado, 204);
            assert.equal(await v.fin, 'vencimiento');
        } finally { await v.cerrar(); }
        assert.ok(!v.vigente());
        await assert.rejects(entrada.consultar(), { code: 'ECONNREFUSED' });
    });
    await t.test('Perder la conexión exclusiva cierra la entrada antes del plazo', async s => {
        const entrada = await entradaLocal();
        let conexion;
        const ejecutar = Client.prototype.query;
        s.mock.method(Client.prototype, 'query', function (texto, ...args) {
            if (typeof texto === 'string' && texto.includes('pg_try_advisory_lock')) conexion = this;
            return ejecutar.call(this, texto, ...args);
        });
        const v = await abrirVentana({ ...datos, vence: en(8) }, entrada);
        try {
            assert.equal((await entrada.consultar()).estado, 204);
            await conexion.end();
            assert.equal(await v.fin, 'fallo');
            assert.ok(!v.vigente());
            await assert.rejects(entrada.consultar(), { code: 'ECONNREFUSED' });
        } finally { await v.cerrar(); }
    });
    await t.test('Un fallo al abrir invoca el cierre y permite reintentar', async () => {
        let cierresParciales = 0;
        await assert.rejects(abrirVentana({ ...datos, vence: en(600) }, {
            abrir() { throw Error('interrupción simulada'); }, cerrar() { cierresParciales++; }
        }), /denegado/);
        assert.equal(cierresParciales, 1);
    });
    await t.test('Un arranque bloqueado consume su plazo, cancela la entrada y suelta el control', async () => {
        let signal, cierres = 0;
        await assert.rejects(abrirVentana({ ...datos, vence: en(2) }, {
            abrir(apertura) {
                signal = apertura.signal;
                return new Promise(() => {});
            },
            cerrar() { cierres++; }
        }), /denegado/);
        assert.ok(signal.aborted);
        assert.equal(cierres, 1);
    });
    const renovar = { tenantId: a, tipo: 'renovar', revisionEsperada: 2, operacionId: randomUUID() };
    let anterior;
    // El reloj del navegador avanza a un paso TOTP nuevo por ventana.
    for (const paso of [1, 2]) {
        const motivo = paso === 1 ? 'manual' : 'vencimiento';
        await t.test('Mismo titular, ambos negocios y vigencia con cierre ' + (paso === 1 ? 'manual' : 'por plazo'), async s => {
            const ahora = Date.now() + paso * 30000;
            s.mock.method(Date, 'now', () => ahora);
            const { vence } = plazosApertura(en(0), paso === 1 ? undefined : en(125));
            const v = await abrirVentana({ ...datos, vence }, servicio);
            try {
                assert.equal((await entrada.consultar(false)).estado, 403);
                assert.equal((await entrada.consultar()).estado, 204);
                if (anterior) {
                    // El navegador conserva la cookie y la prueba CSRF que funcionaban al apagar.
                    assert.ok([401, 403].includes((await listar({ csrf: anterior })).status));
                    assert.ok([401, 403].includes((await cambiar({ ...renovar, csrf: anterior })).status));
                }
                await enviar('prepararIngreso');
                await enviar('iniciarSesion', acceso);
                const { csrf } = await enviar('verificarFactor', { codigo: codigo() });
                const directorio = await listar({ csrf });
                assert.equal(directorio.status, 200);
                assert.equal(directorio.data.negocios.length, 2);
                assert.deepEqual(directorio.data.negocios.map(n => n.slug).sort(), ['cafeteria', 'tresaromas']);
                assert.equal((await historial({ csrf })).status, 403);
                assert.equal((await planes.consultarPlanes({ csrf, tenantId: a })).status, 403);
                assert.equal((await planes.consultarSuscripcion({ csrf, tenantId: a })).status, 403);
                assert.equal((await planes.resumenSuscripciones({ csrf })).status, 403);
                const web = obtenerPool(process.env.CONTROL_DATABASE_URL);
                for (const sql of ['SELECT id FROM plataforma_eventos', 'SELECT database_name FROM control_tenants',
                    'SELECT id FROM soporte_casos', 'SELECT id FROM soporte_historial',
                    'UPDATE control_tenants SET estado=estado WHERE false',
                    'UPDATE plataforma_identidad SET permisos=permisos WHERE false']) {
                    await assert.rejects(web.query(sql), { code: '42501' });
                }
                const ficha = await consultarVigencia({ csrf, tenantId: a });
                assert.equal(ficha.status, 200);
                assert.equal(ficha.data.estadoTecnico, 'activo');
                if (paso === 1) {
                    const fijar = { tenantId: a, tipo: 'fijar_fecha', revisionEsperada: 0,
                        operacionId: randomUUID(), venceEl: '2020-01-01' };
                    assert.equal((await cambiar({ ...fijar, csrf: aleatorio() })).status, 403);
                    enviar.origen = 'https://cafeteria.admicash.test';
                    try {
                        assert.equal((await cambiar({ ...fijar, csrf })).status, 403);
                    } finally {
                        enviar.origen = origen;
                    }
                    assert.equal((await consultarVigencia({ csrf, tenantId: a })).data.revision, 0);
                    const vencida = await cambiar({ ...fijar, csrf });
                    assert.equal(vencida.data.vencida, true);
                    assert.equal(vencida.data.suspendida, false);
                    const suspension = await cambiar({ tenantId: a, tipo: 'suspender', revisionEsperada: 1,
                        operacionId: randomUUID(), csrf });
                    assert.equal(suspension.data.suspendida, true);
                } else {
                    assert.equal(ficha.data.suspendida, true);
                    assert.equal(ficha.data.venceEl, '2020-01-01');
                    const r = await cambiar({ ...renovar, csrf });
                    assert.equal(r.data.suspendida, true);
                    assert.equal(r.data.vencida, false);
                    assert.equal(r.data.revision, 3);
                    assert.deepEqual(await cambiar({ ...renovar, csrf }), r);
                    const activa = await cambiar({ tenantId: a, tipo: 'reactivar', revisionEsperada: 3,
                        operacionId: randomUUID(), csrf });
                    assert.equal(activa.data.suspendida, false);
                    assert.equal(activa.data.venceEl, r.data.venceEl);
                }
                assert.equal((await consultarVigencia({ csrf, tenantId: b })).data.revision, 0);
                anterior = csrf;
                assert.equal((await listar({ csrf })).status, 200);
                // Otro intento de ingreso queda a medias en el instante del cierre.
                await web.query(`INSERT INTO plataforma_retos (resumen,actor,fase,expira_en)
                    VALUES ($1,$2,'ingreso',now()+interval '5 minutes')`, [aleatorio(), datos.contrato.titular]);
                if (paso === 1) await v.cerrar();
                assert.equal(await v.fin, motivo);
            } finally {
                await v.cerrar();
            }
            assert.ok(!v.vigente());
            await assert.rejects(entrada.consultar(), { code: 'ECONNREFUSED' });
            await assert.rejects(entrada.consultar(true, true), { code: 'ECONNREFUSED' });
            const sesiones = await db.query(`SELECT revocada_en IS NOT NULL AS revocada
                FROM plataforma_sesiones WHERE actor=$1`, [datos.contrato.titular]);
            assert.equal(sesiones.rowCount, paso);
            assert.ok(sesiones.rows.every(fila => fila.revocada));
            assert.equal((await db.query('SELECT FROM plataforma_retos WHERE consumido_en IS NULL')).rowCount, 0);
            // Tras cerrar las conexiones web, consultar desde el rol de caja.
            const control = obtenerPool(process.env.CONTROL_DATABASE_URL);
            await enTransaccionPostgres(control, async client => {
                await client.query('SET LOCAL ROLE admicash_pos_web');
                const { rows } = await client.query(`
                    SELECT t.tenant_id, t.estado, v.suspendida FROM control_tenants t
                    LEFT JOIN plataforma_vigencia_manual v USING (tenant_id) WHERE t.estado = 'activo' ORDER BY t.slug`);
                assert.deepEqual(rows, [
                    { tenant_id: a, estado: 'activo', suspendida: paso === 1 },
                    { tenant_id: b, estado: 'activo', suspendida: null }
                ]);
            });
            for (const sql of ['SELECT vence_el FROM plataforma_vigencia_manual',
                'UPDATE plataforma_vigencia_manual SET suspendida=false WHERE false',
                'SELECT id FROM plataforma_eventos']) {
                await assert.rejects(enTransaccionPostgres(control, async client => {
                    await client.query('SET LOCAL ROLE admicash_pos_web');
                    await client.query(sql);
                }), { code: '42501' });
            }
            const eventos = await db.query(`SELECT operacion, resultado FROM plataforma_eventos WHERE actor=$1`,
                [datos.contrato.titular]);
            assert.ok(eventos.rows.some(e => e.operacion === 'negocios.leer' && e.resultado === 'aceptado'));
            assert.ok(eventos.rows.some(e => e.operacion === 'vigencia.suspender' && e.resultado === 'aceptado'));
            assert.ok(JSON.stringify(antes) === JSON.stringify(await estado()));
        });
    }
    await t.test('Una sesión o un reto sin resolver impiden una reapertura inmediata', async () => {
        const actor = datos.contrato.titular;
        await db.query(`INSERT INTO plataforma_sesiones (resumen, actor, mfa_en, actividad_en)
            VALUES ($1,$2,now(),now())`, [aleatorio(), actor]);
        await denegar();
        await db.query('UPDATE plataforma_sesiones SET revocada_en=now() WHERE actor=$1 AND revocada_en IS NULL', [actor]);
        await db.query(`INSERT INTO plataforma_retos (resumen,actor,fase,expira_en)
            VALUES ($1,$2,'ingreso',now()+interval '5 minutes')`, [aleatorio(), actor]);
        await denegar();
        assert.equal(aperturas, 2);
        assert.equal(cierres, aperturas);
    });
});
