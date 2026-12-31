// PANEL-001 / PANEL-002 · Contraste entre el POS y el panel tras una recuperación.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { generateSync } = require('otplib');
const { conBasesPostgres, urlPruebas } = require('../postgres-fixture');
const { ejecutarMigracionesControl, ejecutarMigracionesPlataforma } = require('../../database/migraciones-control');
const { ejecutarMigracionesEnPool } = require('../../database/migraciones-tenant');
const { obtenerPool } = require('../../database/postgres');
const { listarTenantsActivos } = require('../../server/tenancy/tenant-registry');
const { aleatorio } = require('../../server/lib/sesion-plataforma');
const { prepararAltaPrivada } = require('../../server/repositories/identidad-plataforma.repo');
const identidad = require('../../server/actions/identidad-plataforma.actions.js');
// Las consultas históricas siguen siendo internas. El piloto solo publica el directorio acotado.
const {
    listarNegocios: listar, obtenerNegocio: ficha
} = require('../../server/repositories/plataforma.repo');
const { listarAuditoriaPlataforma: historial } = require('../../server/actions/plataforma.actions.js');
const { conciliarControl } = require('../../scripts/conciliar-control');
const { planRol, verificarRol } = require('../../scripts/rol-panel');

const origen = 'https://panel.ejemplo.test';
const local = process.env.POSTGRES_TEST_URL && urlPruebas();
const aislado = local && !local.hostname && local.searchParams.get('port') && local.searchParams.get('user');
const efimero = aislado && process.env.POS_PANEL_CLUSTER_EFIMERO === '/lab/db' &&
    local.searchParams.get('host') === '/lab/socket' && local.searchParams.get('port') === '55421';
const soloSocket = { skip: !aislado && 'Requiere socket con puerto y usuario explícitos' };
const soloEfimero = { skip: !efimero && 'Requiere el clúster efímero con mapa peer de prueba' };

function configurar(t, control) {
    const previo = process.env;
    process.env = {
        ...previo, NODE_ENV: 'test', CONTROL_DATABASE_URL: control.url, TENANCY_MODE: 'AWS_MULTI_TENANT',
        TENANT_HOST_SUFFIX: 'ejemplo.test', PANEL_HABILITADO: 'false', PANEL_ORIGEN: origen,
        PANEL_PROXY_SECRET: aleatorio(), TRUST_PROXY: 'true', SESSION_SECRET: aleatorio(),
        PANEL_SESSION_KEY: aleatorio(), PANEL_TOTP_KEY_V1: aleatorio()
    };
    t.after(() => { process.env = previo; });
}

async function comprobarAislamiento(db) {
    const { rows: [r] } = await db.query(`
        SELECT current_setting('data_directory') = '/lab/db' AND inet_server_addr() IS NULL
            AND current_setting('listen_addresses') = '' AND current_setting('unix_socket_directories') = '/lab/socket'
            AND current_database() ~ '^pos_f3_[a-f0-9]{20}_[01]$' AS efimero`);
    assert.ok(efimero && r.efimero);
}

async function usuarioWeb(plan, rol) {
    const url = new URL(plan.url);
    url.searchParams.set('user', rol);
    process.env.CONTROL_DATABASE_URL = url.href;
    const db = obtenerPool(url.href);
    const { rows: [r] } = await db.query('SELECT session_user = $1 AND current_user = $1 AS propio', [rol]);
    assert.ok(r.propio);
    return db;
}

// Se prueban las acciones de servidor. Solo se simulan el reloj y la capa HTTP de Next.
async function ingresar(t, db, plan, rol) {
    const acceso = { usuario: 'titular.local', password: aleatorio() };
    const invitacion = aleatorio();
    process.env.CONTROL_DATABASE_URL = plan.url;
    assert.ok(await prepararAltaPrivada({ ...acceso, invitacion, base: plan.base, origen }));
    if (rol) await usuarioWeb(plan, rol);
    process.env.PANEL_HABILITADO = 'true';
    let ahora = Date.now() + 30000;
    let csrf;
    const jar = new Map();
    t.mock.method(Date, 'now', () => ahora);
    t.mock.method(require('next/headers'), 'headers', async () => new Headers({
        host: 'panel.ejemplo.test', origin: origen, 'x-forwarded-proto': 'https',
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
    async function enviar(operacion, datos) {
        const r = await identidad[operacion + 'Plataforma']({ ...datos, csrf });
        assert.ok(r.ok, operacion);
        if (r.data?.csrf) csrf = r.data.csrf;
        return r.data;
    }
    await enviar('prepararIngreso');
    const { semilla } = await enviar('inscribir', { ...acceso, invitacion });
    const codigo = () => generateSync({ secret: semilla, epoch: Math.floor(ahora / 1000) });
    const fin = await enviar('confirmarInscripcion', { codigo: codigo() });
    assert.equal(fin.codigos.length, 8);
    await enviar('prepararIngreso');
    await enviar('iniciarSesion', acceso);
    ahora += 30000;
    await enviar('verificarFactor', { codigo: codigo() });
    assert.equal((await db.query('SELECT count(*)::int AS n FROM plataforma_sesiones WHERE revocada_en IS NULL')).rows[0].n, 1);
    return csrf;
}

test('D07 · el directorio y la ficha rechazan un registro parcialmente desvinculado', soloSocket, async t => {
    await conBasesPostgres(['control'], async ({ control }, plan) => {
        configurar(t, plan.control);
        await ejecutarMigracionesControl();
        await ejecutarMigracionesPlataforma();
        const id = randomUUID();
        await control.query(`INSERT INTO control_tenants (tenant_id,nombre,slug,database_name)
            VALUES ($1,'Uno','uno','base_uno'),(gen_random_uuid(),'Dos','dos','base_dos')`, [id]);
        const csrf = await ingresar(t, control, plan.control);
        assert.equal((await listar({ csrf })).data.total, 2);
        await control.query("UPDATE control_tenants SET registro_oid=0 WHERE slug='dos'");
        assert.equal((await listarTenantsActivos()).length, 1);
        // El filtro solo selecciona la fila válida. No debe encubrir el inventario incompleto.
        const respuestas = await Promise.all([listar({ csrf, busqueda: 'uno' }), ficha({ csrf, tenantId: id })]);
        t.diagnostic('Panel local · acceso con mezcla ' + respuestas.map(r => r.status).join('/'));
        for (const r of respuestas) {
            assert.equal(r.status, 503);
            assert.equal(r.data, undefined);
        }
    });
});

test('D10 · el rol del primer ensayo no puede consultar la auditoría', soloEfimero, async t => {
    await conBasesPostgres(['control'], async ({ control }, plan) => {
        configurar(t, plan.control);
        await comprobarAislamiento(control);
        await ejecutarMigracionesControl();
        await ejecutarMigracionesPlataforma();
        await control.query(`CREATE ROLE admicash_panel_legado LOGIN NOINHERIT;
            GRANT USAGE ON SCHEMA public TO admicash_panel_legado;
            GRANT SELECT ON control_tenants, plataforma_migraciones, plataforma_identidad TO admicash_panel_legado;
            GRANT UPDATE (password_hash,factor,ultimo_paso,estado,permisos) ON plataforma_identidad TO admicash_panel_legado;
            GRANT SELECT, INSERT, UPDATE ON plataforma_retos, plataforma_reservas, plataforma_sesiones TO admicash_panel_legado;
            GRANT SELECT, INSERT, UPDATE, DELETE ON plataforma_limites TO admicash_panel_legado;
            GRANT INSERT ON plataforma_eventos TO admicash_panel_legado`);
        const csrf = await ingresar(t, control, plan.control, 'admicash_panel_legado');
        const fallo = await historial({ csrf });
        assert.equal(fallo.status, 403);
        assert.equal(fallo.data, undefined);
        await assert.rejects(obtenerPool(process.env.CONTROL_DATABASE_URL).query(
            'SELECT id FROM plataforma_eventos LIMIT 1'), { code: '42501' });
        t.diagnostic('Panel local · historial con permisos del ensayo 403, SQL 42501');
    });
});

// pg_dump y pg_restore solo reciben bases generadas por este fixture.
function copiar(plan) {
    function ejecutar(programa, destino, args, input) {
        assert.match(destino.base, /^pos_f3_[a-f0-9]{20}_[01]$/);
        const url = new URL(local);
        url.pathname = '/' + destino.base;
        assert.equal(url.href, destino.url);
        const r = spawnSync(programa, ['--no-password', '--dbname', destino.base, ...args], {
            input, timeout: 20000, maxBuffer: 8 << 20,
            env: { PATH: process.env.PATH, PGHOST: local.searchParams.get('host'),
                PGPORT: local.searchParams.get('port'), PGUSER: local.searchParams.get('user') }
        });
        assert.equal(r.status, 0, programa);
        return r.stdout;
    }
    const corte = ejecutar('pg_dump', plan.control, ['--format=custom']);
    try {
        ejecutar('pg_restore', plan.copia, ['--no-owner', '--no-privileges', '--single-transaction'], corte);
    } finally {
        corte.fill(0);
    }
}

test('D05/D07/D10 · dos negocios v30, copia, reversión, ingreso y auditoría con rol limitado', soloEfimero, async t => {
    await conBasesPostgres(['control', 'copia', 'cafeteria', 'tresaromas'], async (pools, plan) => {
        const { control, copia } = pools;
        configurar(t, plan.control);
        await comprobarAislamiento(control);
        await comprobarAislamiento(copia);
        await ejecutarMigracionesControl();
        await ejecutarMigracionesPlataforma();
        const ids = new Map();
        for (const slug of ['cafeteria', 'tresaromas']) {
            const id = randomUUID();
            ids.set(slug, id);
            assert.equal(await ejecutarMigracionesEnPool(pools[slug]), 30);
            await pools[slug].query(`INSERT INTO usuarios (tenant_id,nombre,nombre_usuario,rol,pin_o_password)
                VALUES ($1,'Propietario','propietario','propietario','')`, [id]);
            await control.query(`INSERT INTO control_tenants (tenant_id,nombre,slug,database_name,schema_version)
                VALUES ($1,$2,$2,$3,30)`, [id, slug, plan[slug].base]);
        }
        await control.query(`INSERT INTO control_tenants (tenant_id,nombre,slug,database_name,schema_version,estado)
            VALUES (gen_random_uuid(),'Archivo','archivo',$1,30,'archivado')`, [plan.control.base + '_retirada']);
        const antes = (await control.query('SELECT * FROM control_tenants ORDER BY slug')).rows;
        copiar(plan);
        const conciliar = (...args) => conciliarControl([plan.copia.base, ...args]);
        async function activos() {
            process.env.CONTROL_DATABASE_URL = plan.copia.url;
            try { return (await listarTenantsActivos()).map(n => n.slug).sort(); }
            finally { process.env.CONTROL_DATABASE_URL = plan.control.url; }
        }
        assert.deepEqual(await activos(), []);
        const { huella } = await conciliar('--comprobar');
        await conciliar('--apply', huella);
        assert.deepEqual(await activos(), [...ids.keys()]);
        await conciliar('--revertir', huella);
        assert.deepEqual(await activos(), []);
        await conciliar('--apply', huella);
        assert.deepEqual(await activos(), [...ids.keys()]);

        // Solo en este clúster efímero. No retirar permisos PUBLIC a un clúster compartido.
        for (const { base } of Object.values(plan)) {
            assert.match(base, /^pos_f3_[a-f0-9]{20}_[0-3]$/);
            if (base !== plan.copia.base) await control.query('REVOKE CONNECT ON DATABASE ' + base + ' FROM PUBLIC');
        }
        await copia.query(planRol());
        const web = await usuarioWeb(plan.copia, 'admicash_panel_web');
        const verificar = () => verificarRol(web, plan.copia.base);
        await assert.rejects(verificar(), /contrato/); // TEMPORARY heredado de PUBLIC.
        await copia.query('REVOKE TEMPORARY ON DATABASE ' + plan.copia.base + ' FROM PUBLIC');
        assert.ok((await verificar()).rolVerificado);
        await copia.query('GRANT SELECT (database_secret_ref) ON control_tenants TO admicash_panel_web');
        await assert.rejects(verificar(), /contrato/);
        await copia.query('REVOKE SELECT (database_secret_ref) ON control_tenants FROM admicash_panel_web');
        // La web puede registrar eventos, pero no leerlos, ni siquiera por columna.
        await copia.query('GRANT SELECT (actor) ON plataforma_eventos TO admicash_panel_web');
        await assert.rejects(verificar(), /contrato/);
        await copia.query('REVOKE SELECT (actor) ON plataforma_eventos FROM admicash_panel_web');
        assert.ok((await verificar()).rolVerificado);
        await copia.query('GRANT SELECT ON plataforma_eventos TO admicash_panel_web');
        await assert.rejects(verificar(), /contrato/);
        await copia.query('REVOKE SELECT ON plataforma_eventos FROM admicash_panel_web');
        assert.ok((await verificar()).rolVerificado);
        await assert.rejects(web.query('SELECT actor FROM plataforma_eventos'), { code: '42501' });

        const { rows: [limites] } = await web.query(`SELECT
            has_database_privilege($1, 'CONNECT') OR has_database_privilege($2, 'CONNECT') AS operativas,
            has_schema_privilege('public', 'CREATE') AS ddl,
            has_any_column_privilege('plataforma_identidad','INSERT') AS alta,
            has_table_privilege('plataforma_eventos','DELETE,TRUNCATE') AS borrado`,
        [plan.cafeteria.base, plan.tresaromas.base]);
        assert.deepEqual(limites, { operativas: false, ddl: false, alta: false, borrado: false });
        for (const sql of [
            'SELECT database_name FROM control_tenants',
            'SELECT database_secret_ref FROM control_tenants',
            "UPDATE control_tenants SET estado='activo' WHERE false",
            "UPDATE plataforma_eventos SET motivo='otro' WHERE false",
            'DELETE FROM plataforma_eventos WHERE false'
        ]) await assert.rejects(web.query(sql), { code: '42501' });

        const csrf = await ingresar(t, copia, plan.copia, 'admicash_panel_web');
        const primera = await listar({ csrf, estado: 'activo', limite: 1 });
        assert.equal(primera.status, 200);
        assert.equal(primera.data.total, 2);
        const segunda = await listar({ csrf, estado: 'activo', limite: 1, cursor: primera.data.siguiente });
        assert.equal(segunda.status, 200);
        assert.equal(segunda.data.siguiente, null);
        const entidades = [...primera.data.negocios, ...segunda.data.negocios];
        assert.deepEqual(entidades.map(n => n.slug), [...ids.keys()]);
        for (const n of entidades) {
            const r = await ficha({ csrf, tenantId: ids.get(n.slug) });
            assert.equal(r.status, 200);
            assert.equal(r.data.tenantId, n.tenantId);
            assert.equal(r.data.version, 30);
            assert.equal(r.data.slug, n.slug);
            assert.ok(!JSON.stringify(r).includes('pos_f3_'));
        }
        const auditoria = await historial({ csrf });
        assert.equal(auditoria.status, 403);
        assert.equal(auditoria.data, undefined);
        const { rows: eventos } = await copia.query(`SELECT destino FROM plataforma_eventos
            WHERE operacion = 'negocios.leer' AND resultado = 'aceptado'
            AND destino = ANY($1::uuid[])`, [[...ids.values()]]);
        for (const id of ids.values()) assert.ok(eventos.some(e => e.destino === id));
        const cerrada = await identidad.cerrarSesionPlataforma({ csrf });
        assert.equal(cerrada.status, 204);
        assert.equal((await listar({ csrf })).ok, false);
        assert.deepEqual((await control.query('SELECT * FROM control_tenants ORDER BY slug')).rows, antes);
        assert.equal((await control.query('SELECT FROM plataforma_identidad')).rowCount, 0);
        process.env.CONTROL_DATABASE_URL = plan.control.url;
        process.env.PANEL_HABILITADO = 'false';
        // La identidad y los eventos ya evolucionaron. El plan inicial no se puede volver a usar.
        await assert.rejects(conciliar('--revertir', huella), /difiere/);
        t.diagnostic('Panel local · dos fichas v30, dos eventos, MFA, cierre y privilegios verificados');
    });
});
