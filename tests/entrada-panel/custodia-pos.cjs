'use strict';

// PANEL-001. Sin parámetros de conexión externos. Requiere un laboratorio desechable.
const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { setTimeout: esperar } = require('node:timers/promises');
const bcrypt = require('bcryptjs');
const { generateSync, generateSecret } = require('otplib');
const { obtenerPool, cerrarPoolsPostgres } = require('../../database/postgres');
const { ejecutarMigracionesControl, ejecutarMigracionesPlataforma } = require('../../database/migraciones-control');
const { aleatorio, cifrarFactor, verificarFactor } = require('../../server/lib/sesion-plataforma');
const { ejecutar } = require('../../scripts/custodia-plataforma');
const { firmar } = require('../../scripts/firmar-custodia');
const { rol, planCustodia, verificarCustodia } = require('../../scripts/rol-custodia');
const { planRol, verificarRol } = require('../../scripts/rol-panel');
const pos = require('../../deploy/panel/rol-pos.cjs');

const url = usuario => 'postgresql:///control_plane?host=%2Flab%2Fsocket&port=5432&user=' + usuario;
const origen = 'https://panel.ejemplo.test';
const rechazo = (cliente, sql) => assert.rejects(cliente.query(sql), { code: '42501' });

test('PANEL-001 · la custodia registra el incidente sin permisos de alta ni privilegios del POS', async t => {
    assert(process.cwd() === '/lab/app' && process.getuid() !== 0 && process.env.HOME === '/lab/home');
    assert(/ \/lab .* - tmpfs /.test(readFileSync('/proc/self/mountinfo', 'utf8')));
    assert(!process.env.POSTGRES_TEST_URL && !process.env.CONTROL_DATABASE_URL);
    assert.equal(process.env.PANEL_HABILITADO, 'false');
    const par = generateKeyPairSync('ed25519');
    const privada = clave => clave.export({ format: 'der', type: 'pkcs8' }).toString('base64');
    Object.assign(process.env, {
        NODE_ENV: 'production', TENANCY_MODE: 'AWS_MULTI_TENANT', TENANT_HOST_SUFFIX: 'ejemplo.test',
        CONTROL_DATABASE_URL: url('operador'), PANEL_ORIGEN: origen, PANEL_ROL_CUSTODIA: rol,
        PANEL_SESSION_KEY: aleatorio(), PANEL_TOTP_KEY_V1: aleatorio(),
        PANEL_CUSTODIA_PUBLICA: par.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
    });
    t.after(cerrarPoolsPostgres);
    const db = obtenerPool(url('operador'));
    const { rows: [inicio] } = await db.query(`SELECT current_user='operador' AND current_database()='control_plane'
        AND inet_server_addr() IS NULL AND current_setting('listen_addresses')=''
        AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace) AS vacia`);
    assert(inicio.vacia);
    await ejecutarMigracionesControl();
    await ejecutarMigracionesPlataforma({ planes: true, suscripciones: true, pruebas: true, soporte: true });
    await db.query(planRol());
    await db.query('BEGIN; ' + pos.plan() + '; COMMIT;');
    await db.query(planCustodia().replace(/COMMIT;$/, 'ROLLBACK;'));
    assert.equal((await db.query('SELECT FROM pg_roles WHERE rolname=$1', [rol])).rowCount, 0);
    await db.query(planCustodia());
    assert.equal((await db.query('SELECT rolcanlogin FROM pg_roles WHERE rolname=$1', [rol])).rows[0].rolcanlogin, false);
    await db.query('ALTER ROLE ' + pos.rol + ' LOGIN; ALTER ROLE ' + rol + ' LOGIN');
    const c = obtenerPool(url(rol)), caja = obtenerPool(url(pos.rol));
    await pos.verificar(caja);
    await verificarRol(obtenerPool(url('admicash_panel_web')), 'control_plane');
    assert(await verificarCustodia(c));
    assert(!await verificarCustodia(caja));
    await rechazo(c, 'SELECT * FROM control_tenants');
    await rechazo(c, 'INSERT INTO plataforma_identidad DEFAULT VALUES');
    await rechazo(c, "UPDATE plataforma_identidad SET password_hash='prueba'");
    await rechazo(c, "UPDATE plataforma_identidad SET permisos='{}'");
    await rechazo(c, 'SELECT factor FROM plataforma_identidad');
    await rechazo(c, 'SELECT * FROM soporte_historial');
    const evento = operacion => `INSERT INTO plataforma_eventos(id,operacion,destino,resultado,motivo,correlacion)
        VALUES(gen_random_uuid(),'${operacion}',gen_random_uuid(),'aceptado','custodia',gen_random_uuid())`;
    await rechazo(caja, evento('bloquear'));
    await rechazo(c, evento('soporte.local.crear'));
    await db.query(evento('ingreso'));
    assert.equal((await c.query('SELECT id FROM plataforma_eventos')).rowCount, 0);
    const id = randomUUID(), password = aleatorio(), secretoViejo = generateSecret();
    const hash = await bcrypt.hash(password, 12);
    const destino = { titular: id, origen, base: 'control_plane' };
    await db.query(`INSERT INTO plataforma_identidad(id,usuario,estado,password_hash,permisos,factor,ultimo_paso)
        VALUES($1,'prueba','activa',$2,'{sesion}',$3,1)`, [id, hash, cifrarFactor(id, secretoViejo)]);
    await db.query('INSERT INTO plataforma_sesiones(actor,resumen,mfa_en,actividad_en) VALUES($1,$2,now(),now())', [id, aleatorio()]);
    await db.query('INSERT INTO plataforma_reservas(actor,resumen) VALUES($1,$2)', [id, aleatorio()]);
    await db.query(`INSERT INTO plataforma_retos(actor,resumen,fase,expira_en)
        VALUES($1,$2,'ingreso',clock_timestamp()+interval '5 minutes')`, [id, aleatorio()]);
    process.env.CONTROL_DATABASE_URL = url(rol);
    await db.query('GRANT INSERT ON plataforma_identidad TO ' + rol);
    assert.equal(await ejecutar('--bloquear', destino), false);
    await db.query('REVOKE INSERT ON plataforma_identidad FROM ' + rol);
    assert.equal(await ejecutar('--solicitar', destino), false);
    assert.equal(await ejecutar('--bloquear', destino), true);
    const estado = async () => {
        const { rows: [r] } = await db.query(`SELECT estado, password_hash, permisos, factor, ultimo_paso,
            (SELECT count(*)::int FROM plataforma_sesiones WHERE revocada_en IS NULL) AS sesiones,
            (SELECT count(*)::int FROM plataforma_retos WHERE consumido_en IS NULL) AS retos,
            (SELECT count(*)::int FROM plataforma_reservas WHERE invalidado_en IS NULL) AS reservas
            FROM plataforma_identidad WHERE id=$1`, [id]);
        assert(r.password_hash === hash && r.sesiones === 0 && r.retos === 0);
        assert.deepEqual(r.permisos, ['sesion']);
        return r;
    };
    assert.equal((await estado()).reservas, 0);
    const confirmar = async clave => {
        const solicitud = await ejecutar('--solicitar', destino);
        assert(solicitud);
        const autorizacion = firmar({ solicitud, privada: privada(clave),
            destino: { ...destino, bloqueo: solicitud.bloqueo } });
        const resto = Date.now() % 30000;
        if (resto > 26000) await esperar(30100 - resto);
        return { autorizacion, password, codigo: generateSync({ secret: autorizacion.semilla }) };
    };
    const ajena = await confirmar(generateKeyPairSync('ed25519').privateKey);
    assert.equal(await ejecutar('--confirmar', ajena), false);
    assert.equal((await estado()).estado, 'bloqueada');
    const propia = await confirmar(par.privateKey);
    assert.equal(await ejecutar('--confirmar', propia), true);
    assert.equal(await ejecutar('--confirmar', propia), false);
    const final = await estado();
    assert(final.estado === 'activa' && final.reservas === 8);
    const paso = Number(final.ultimo_paso);
    assert.equal(verificarFactor(id, final.factor, propia.codigo, paso, Date.now()), null);
    await esperar(Math.max(0, (paso + 1) * 30000 + 100 - Date.now()));
    const ahora = Date.now(), epoch = Math.floor(ahora / 1000);
    const viejo = generateSync({ secret: secretoViejo, epoch });
    const nuevo = generateSync({ secret: propia.autorizacion.semilla, epoch });
    assert(viejo !== nuevo);
    assert.equal(verificarFactor(id, final.factor, viejo, paso, ahora), null);
    assert.equal(verificarFactor(id, final.factor, nuevo, paso, ahora), paso + 1);
    const { rows } = await c.query('SELECT operacion,resultado,motivo FROM plataforma_eventos ORDER BY instante');
    assert.deepEqual(rows.map(r => r.motivo), ['custodia','custodia','credencial','custodia','custodia','vigencia']);
    assert.equal((await db.query('SELECT id FROM plataforma_eventos')).rowCount, 7);
    await pos.verificar(caja);
});
