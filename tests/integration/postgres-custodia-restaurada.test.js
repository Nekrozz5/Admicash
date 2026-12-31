// PANEL-001 y PANEL-002. Solo bases nuevas del fixture, sin tráfico del panel.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { generateKeyPairSync, randomUUID } = require('node:crypto');
const { setTimeout: esperar } = require('node:timers/promises');
const bcrypt = require('bcryptjs');
const { generateSecret, generateSync } = require('otplib');
const { conBasesPostgres, urlPruebas } = require('../postgres-fixture');
const { ejecutarMigracionesControl, ejecutarMigracionesPlataforma } = require('../../database/migraciones-control');
const { copiarAlCorte, cotejarInventario } = require('../../scripts/recovery-snapshot');
const { ejecutar } = require('../../scripts/custodia-plataforma');
const { aleatorio, cifrarFactor, resumen, verificarFactor } = require('../../server/lib/sesion-plataforma');

const origen = 'https://panel.ejemplo.test';
const mantenimiento = process.env.POSTGRES_TEST_URL && urlPruebas();
const local = mantenimiento && !mantenimiento.hostname &&
    mantenimiento.searchParams.get('port') && mantenimiento.searchParams.get('user');

// Evitar heredar PG*, opciones de conexión, claves o un servicio de libpq.
// El archivo custom solo viaja por tuberías y memoria del proceso.
function postgres(programa, plan, opciones, input) {
    const url = urlPruebas();
    const params = url.searchParams;
    const host = params.get('host');
    const port = params.get('port');
    const user = params.get('user');
    assert.ok(!url.hostname && host.startsWith('/') && /^\d+$/.test(port) && user);
    assert.match(plan.base, /^pos_f3_[a-f0-9]{20}_[01]$/);
    url.pathname = '/' + plan.base;
    assert.ok(url.href === plan.url);
    const r = spawnSync(programa, [
        '--no-password', '--host', host, '--port', port, '--username', user, '--dbname', plan.base, ...opciones
    ], { env: { PATH: process.env.PATH, PGCONNECT_TIMEOUT: '5' }, timeout: 20000, maxBuffer: 8 << 20, input });
    assert.equal(r.status, 0, programa + ' no completó el corte local');
    return r.stdout;
}

async function verificarCorte(pool, metadata) {
    const cliente = await pool.connect();
    try {
        await cliente.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        return await cotejarInventario(cliente, metadata, 'control');
    } finally {
        try { await cliente.query('ROLLBACK'); } finally { cliente.release(); }
    }
}

async function estado(pool, id) {
    const { rows } = await pool.query(
        'SELECT id, estado, factor, ultimo_paso, permisos, password_hash, ' +
        '(SELECT count(*)::int FROM plataforma_sesiones WHERE actor=$1 AND revocada_en IS NULL) AS sesiones, ' +
        '(SELECT count(*)::int FROM plataforma_reservas WHERE actor=$1 AND consumido_en IS NULL AND invalidado_en IS NULL) AS reservas, ' +
        '(SELECT count(*)::int FROM plataforma_retos WHERE actor=$1 AND consumido_en IS NULL) AS retos ' +
        'FROM plataforma_identidad WHERE titular AND id=$1', [id]);
    assert.equal(rows.length, 1);
    const r = rows[0];
    return { ...r, conteos: [r.estado, r.sesiones, r.reservas, r.retos] };
}

function firmarAparte(privada, solicitud, destino) {
    // El firmante solo recibe el mensaje por stdin, sin conexión ni entorno de mantenimiento.
    const r = spawnSync(process.execPath, ['scripts/firmar-custodia.js'], {
        env: {}, encoding: 'utf8', timeout: 10000, input: JSON.stringify({ privada, solicitud, destino })
    });
    assert.ok(r.status === 0 && !r.stderr, 'El proceso de firma rechazó la solicitud');
    return JSON.parse(r.stdout);
}

test('PANEL-002 · reconciliar un bloqueo posterior al corte antes de recuperar al titular', {
    skip: !local && 'Requiere POSTGRES_TEST_URL con socket privado, puerto y usuario explícitos'
}, async t => {
    // La herramienta de laboratorio exige el sufijo _0 para el control que se recupera.
    await conBasesPostgres(['recuperada', 'fuente'], async ({ recuperada, fuente }, plan) => {
        const { privateKey, publicKey } = generateKeyPairSync('ed25519');
        const { rows: [conexion] } = await recuperada.query(
            "SELECT current_user AS rol, inet_server_addr() IS NULL AND current_setting('listen_addresses')='' AS aislado");
        assert.ok(conexion.aislado);
        Object.assign(process.env, {
            NODE_ENV: 'test', TENANCY_MODE: 'AWS_MULTI_TENANT', TENANT_HOST_SUFFIX: 'ejemplo.test',
            PANEL_HABILITADO: 'false', PANEL_ORIGEN: origen, CONTROL_DATABASE_URL: plan.fuente.url,
            PANEL_SESSION_KEY: aleatorio(), PANEL_TOTP_KEY_V1: aleatorio(), PANEL_ROL_CUSTODIA: conexion.rol,
            PANEL_CUSTODIA_PUBLICA: publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
        });
        await ejecutarMigracionesControl();
        await ejecutarMigracionesPlataforma({
            planes: true, suscripciones: true, pruebas: true, cobros: true, altas: true, soporte: true
        });
        const id = randomUUID();
        const password = aleatorio();
        const hash = await bcrypt.hash(password, 12);
        const permisos = ['sesion', 'negocios.leer'];
        const factor = cifrarFactor(id, generateSecret());
        await fuente.query("INSERT INTO plataforma_identidad (id,usuario,estado,password_hash,permisos,factor,ultimo_paso) " +
            "VALUES ($1,'titular-sintetico','activa',$2,$3,$4,1)", [id, hash, permisos, factor]);
        await fuente.query('INSERT INTO plataforma_sesiones (actor,resumen,mfa_en,actividad_en) VALUES ($1,$2,now(),now())',
            [id, aleatorio()]);
        const anterior = resumen(origen, 'reserva', aleatorio());
        await fuente.query('INSERT INTO plataforma_reservas (actor,resumen) VALUES ($1,$2)', [id, anterior]);
        await fuente.query("INSERT INTO plataforma_retos (actor,resumen,fase,expira_en,factor) " +
            "VALUES ($1,$2,'reinscripcion',now()+interval '5 minutes',$3)", [id, aleatorio(), factor]);

        let copia;
        const metadatos = await copiarAlCorte(fuente, true, snapshot => {
            copia = postgres('pg_dump', plan.fuente, ['--format=custom', '--snapshot', snapshot]);
        });
        // El bloqueo autorizado ocurrió después del corte. La copia aún conserva acceso antiguo.
        await fuente.query("UPDATE plataforma_identidad SET estado='bloqueada',factor=NULL,ultimo_paso=NULL WHERE id=$1", [id]);
        const bloqueada = ['bloqueada', 0, 0, 0];
        assert.deepEqual((await estado(fuente, id)).conteos, bloqueada);
        await assert.rejects(verificarCorte(fuente, metadatos), /difiere del corte/);
        const inicio = performance.now();
        try {
            postgres('pg_restore', plan.recuperada, ['--single-transaction', '--no-owner'], copia);
        } finally { copia.fill(0); }
        const control = await verificarCorte(recuperada, metadatos);
        assert.ok(control.coincide && control.tablas > 0);
        const historial = await recuperada.query('SELECT version FROM plataforma_migraciones ORDER BY version');
        assert.deepEqual(historial.rows.map(r => r.version), [1, 2, 3]);
        t.diagnostic('Corte coincidente de ' + control.tablas + ' tablas en ' + Math.ceil(performance.now() - inicio) + ' ms');
        assert.deepEqual((await estado(recuperada, id)).conteos, ['activa', 1, 1, 1]);
        const destino = { origen, base: plan.recuperada.base, titular: id };
        process.env.CONTROL_DATABASE_URL = plan.recuperada.url;
        assert.equal(await ejecutar('--solicitar', destino), false);
        assert.ok(await ejecutar('--bloquear', destino));
        assert.deepEqual((await estado(recuperada, id)).conteos, bloqueada);
        const { rows: [evento] } = await recuperada.query(
            "SELECT id FROM plataforma_eventos WHERE operacion='bloquear' AND destino=$1 AND resultado='aceptado'", [id]);
        const solicitud = await ejecutar('--solicitar', destino);
        assert.ok(solicitud && solicitud.bloqueo === evento.id);
        const autorizacion = firmarAparte(privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
            solicitud, { ...destino, bloqueo: evento.id });
        const resto = Date.now() % 30000;
        if (resto > 26000) await esperar(30100 - resto);
        const datos = { autorizacion, password, codigo: generateSync({ secret: autorizacion.semilla }) };
        assert.ok(await ejecutar('--confirmar', datos));
        assert.equal(await ejecutar('--confirmar', datos), false);
        const final = await estado(recuperada, id);
        assert.deepEqual(final.conteos, ['activa', 0, 8, 0]);
        assert.ok(final.id === id && final.password_hash === hash && final.factor && final.factor !== factor);
        assert.deepEqual(final.permisos, permisos);
        const paso = Number(final.ultimo_paso);
        assert.equal(verificarFactor(id, final.factor, datos.codigo, paso, paso * 30000), null);
        const siguiente = generateSync({ secret: autorizacion.semilla, epoch: (paso + 1) * 30 });
        assert.equal(verificarFactor(id, final.factor, siguiente, paso, (paso + 1) * 30000), paso + 1);
        const { rows } = await recuperada.query('SELECT resumen FROM plataforma_reservas ' +
            'WHERE actor=$1 AND invalidado_en IS NULL AND consumido_en IS NULL', [id]);
        assert.ok(rows.every(r => r.resumen !== anterior) && autorizacion.reservas.every(c =>
            rows.some(r => r.resumen === resumen(origen, 'reserva', c))));
        const eventos = await recuperada.query('SELECT operacion,resultado FROM plataforma_eventos ' +
            'WHERE correlacion=$1 ORDER BY instante', [evento.id]);
        assert.deepEqual(eventos.rows.map(r => [r.operacion, r.resultado]), [
            ['custodia.solicitar', 'aceptado'], ['custodia.confirmar', 'aceptado'], ['custodia.confirmar', 'rechazado']
        ]);
        assert.deepEqual((await estado(fuente, id)).conteos, bloqueada);
        assert.equal(process.env.PANEL_HABILITADO, 'false');
    });
});
