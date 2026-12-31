// Solo contra el clúster temporal sin TCP. La prueba de ventanas verifica
// la identidad real. Aquí se controla la sesión para competir entre conexiones.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { Client } = require('pg');
const { obtenerPool, cerrarPoolsPostgres, enTransaccionPostgres } = require('../../database/postgres');
const { ejecutarMigracionesControl, ejecutarMigracionesPlataforma, migrarVigenciaManual } =
    require('../../database/migraciones-control');

const mantenimiento = process.env.POSTGRES_VIGENCIA_TEST_URL || process.env.POSTGRES_TEST_URL;

async function preparar(t) {
    const original = process.env;
    const url = new URL(mantenimiento);
    const socket = url.searchParams.get('host');
    assert.equal(original.NODE_ENV, 'test');
    assert.equal(url.hostname, '');
    assert.equal(url.pathname, '/postgres');
    assert.ok(socket?.startsWith('/') && url.searchParams.has('port') && url.searchParams.has('user'));
    assert.ok(!original.POS_PANEL_CLUSTER_EFIMERO);
    const admin = new Client({ connectionString: url.href });
    await admin.connect();
    const base = 'pos_f3_' + randomBytes(10).toString('hex') + '_0';
    let creada = false;
    t.after(async () => {
        process.env = original;
        try {
            await cerrarPoolsPostgres();
            if (creada) await admin.query('DROP DATABASE ' + base);
        } finally {
            await admin.end();
        }
    });
    const { rows: [r] } = await admin.query(`
        SELECT inet_server_addr() IS NULL AND current_setting('listen_addresses') = ''
            AND current_setting('unix_socket_directories') = $1 AS privado`, [socket]);
    assert.equal(r.privado, true);
    await admin.query('CREATE DATABASE ' + base + ' TEMPLATE template0');
    creada = true;
    url.pathname = '/' + base;
    process.env = { ...original, POSTGRES_TEST_URL: mantenimiento, CONTROL_DATABASE_URL: url.href, PANEL_HABILITADO: 'false' };
    await ejecutarMigracionesControl();
    await ejecutarMigracionesPlataforma();
    await migrarVigenciaManual();
    await migrarVigenciaManual();
    const a = randomUUID(), b = randomUUID();
    await obtenerPool(url.href).query(`
        INSERT INTO control_tenants (tenant_id,nombre,slug,database_name,schema_version)
        VALUES ($1,'A','a','ensayo_a',30),($2,'B','b','ensayo_b',30)`, [a, b]);
    return { a, b, pool: () => obtenerPool(url.href, { max: 5 }) };
}

test('Vigencia manual en control de ensayo', {
    skip: !mantenimiento && 'Requiere PostgreSQL temporal por socket privado'
}, async t => {
    const { a, b, pool } = await preparar(t);
    const permisos = new Set(['vigencia.leer', 'vigencia.gestionar']);
    const actor = { id: randomUUID(), tienePermiso: p => permisos.has(p) };
    let local;
    const contexto = require('../../server/tenancy/tenant-context');
    t.mock.method(contexto, 'exigirContextoTenant', () => ({ tenantId: local }));
    t.mock.method(contexto, 'obtenerContextoTenantActual', () => local ? { tenantId: local } : null);
    t.mock.method(require('next/headers'), 'headers', async () => new Headers());
    t.mock.method(require('../../server/repositories/identidad-plataforma.repo'), 'consultarConSesionPlataforma',
        async (request, permiso, resolver, csrf) => {
            assert.equal(request.method, 'POST');
            assert.equal(permiso, 'negocios.leer');
            assert.equal(csrf, 'ensayo');
            return enTransaccionPostgres(pool(), async client => ({ ok: true, data: await resolver(client, actor) }));
        });
    const { consultarVigenciaManual, cambiarVigenciaManual, conAperturaLocal } =
        require('../../server/repositories/vigencia-manual.repo');
    const leer = tenantId => consultarVigenciaManual({ tenantId, csrf: 'ensayo' });
    const solicitud = (tenantId, tipo, revisionEsperada, extra) =>
        ({ csrf: 'ensayo', tenantId, tipo, revisionEsperada, operacionId: randomUUID(), ...extra });
    const cambiar = (...args) => cambiarVigenciaManual(solicitud(...args));
    // El callback representa exclusivamente el límite de la apertura.
    const aperturas = [];
    async function abrir(tenantId) {
        local = tenantId;
        try {
            await conAperturaLocal(async () => { aperturas.push(tenantId); });
        } finally {
            local = null;
        }
    }

    await t.test('Permisos independientes y verificación de todo el directorio', async () => {
        permisos.delete('vigencia.gestionar');
        assert.equal((await cambiar(a, 'suspender', 0)).status, 403);
        assert.equal((await leer(a)).data.revision, 0);
        permisos.delete('vigencia.leer');
        assert.equal((await leer(a)).status, 403);
        permisos.add('vigencia.leer');
        permisos.add('vigencia.gestionar');
        assert.equal((await leer(randomUUID())).status, 404);
        assert.equal((await cambiar(a, 'alta', 0)).status, 400);
        await pool().query('UPDATE control_tenants SET registro_oid=0 WHERE tenant_id=$1', [b]);
        assert.equal((await cambiar(a, 'renovar', 0)).status, 503);
        await pool().query("UPDATE control_tenants SET registro_oid='control_tenants'::regclass::oid WHERE tenant_id=$1", [b]);
    });

    await t.test('El corte avisa, la suspensión persiste sin conexiones del panel y B sigue abriendo', async () => {
        const vencida = await cambiar(a, 'fijar_fecha', 0, { venceEl: '2020-01-01' });
        assert.equal(vencida.data.vencida, true);
        await abrir(a);
        const suspendida = await cambiar(a, 'suspender', 1);
        assert.equal(suspendida.data.suspendida, true);
        await cerrarPoolsPostgres();
        await assert.rejects(abrir(a), { status: 403 });
        await abrir(b);
        assert.deepEqual(aperturas, [a, b]);
        assert.deepEqual(await leer(a), suspendida);
        assert.equal((await leer(b)).data.revision, 0);
    });

    await t.test('Dos reintentos confirman un mes, una clave no se puede trasladar ni reciclar', async () => {
        const datos = solicitud(a, 'renovar', 2);
        const [primera, segunda] = await Promise.all([cambiarVigenciaManual(datos), cambiarVigenciaManual(datos)]);
        assert.equal(primera.data.revision, 3);
        assert.deepEqual(primera, segunda);
        assert.equal(primera.data.suspendida, true);
        await assert.rejects(abrir(a), { status: 403 });
        assert.equal((await cambiarVigenciaManual({ ...datos, tenantId: b, revisionEsperada: 0 })).status, 409);
        assert.equal((await leer(b)).data.revision, 0);
        const cambios = await Promise.all([cambiar(a, 'renovar', 3), cambiar(a, 'fijar_fecha', 3, { venceEl: '2020-02-01' })]);
        assert.deepEqual(cambios.map(r => r.status).sort(), [200, 409]);
        assert.equal((await cambiarVigenciaManual({ ...datos, revisionEsperada: 4 })).status, 409);
        const { rows } = await pool().query(`SELECT destino FROM plataforma_eventos
            WHERE correlacion = $1 AND motivo = 'ok' AND resultado = 'aceptado'`, [datos.operacionId]);
        assert.deepEqual(rows, [{ destino: a }]);
        const activa = await cambiar(a, 'reactivar', 4);
        assert.equal(activa.data.suspendida, false);
        assert.equal(activa.data.estadoTecnico, 'activo');
        await abrir(a);
        assert.deepEqual(aperturas, [a, b, a]);
    });

    await t.test('Reactivar comercialmente nunca levanta el bloqueo técnico', async () => {
        await pool().query("UPDATE control_tenants SET estado='suspendido' WHERE tenant_id=$1", [b]);
        assert.equal((await cambiar(b, 'suspender', 0)).status, 200);
        assert.equal((await cambiar(b, 'reactivar', 1)).data.estadoTecnico, 'suspendido');
        await assert.rejects(abrir(b), { status: 403 });
        await abrir(a);
    });

    await t.test('Reversión del ensayo conserva directorio y registro de seguridad', async () => {
        await migrarVigenciaManual({ revertir: true });
        const { rows: [r] } = await pool().query(`
            SELECT to_regclass('plataforma_vigencia_manual') IS NULL AND to_regclass('vigencia_operacion_unica') IS NULL
                AND (SELECT count(*) FROM control_tenants) = 2
                AND EXISTS (SELECT FROM plataforma_eventos WHERE operacion = 'vigencia.renovar') AS ok`);
        assert.equal(r.ok, true);
    });
});
