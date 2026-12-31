// PANEL-002 · Solo restauraciones lógicas en bases nuevas sobre socket privado.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { conBasesPostgres, urlPruebas } = require('../postgres-fixture');
const { ejecutarMigracionesControl, ejecutarMigracionesPlataforma } = require('../../database/migraciones-control');
const { ejecutarMigracionesEnPool } = require('../../database/migraciones-tenant');
const { listarTenantsActivos, obtenerTenantPorSlug } = require('../../server/tenancy/tenant-registry');
const { conciliarControl } = require('../../scripts/conciliar-control');

const url = process.env.POSTGRES_TEST_URL && urlPruebas();
const local = url && !url.hostname && url.searchParams.get('port') && url.searchParams.get('user');
const opciones = { skip: !local && 'Requiere socket PostgreSQL privado con puerto y usuario' };

function copiar(plan) {
    function ejecutar(programa, base, args, input) {
        assert.match(base, /^pos_f3_[a-f0-9]{20}_[01]$/);
        const r = spawnSync(programa, ['--no-password', '--host', url.searchParams.get('host'),
            '--port', url.searchParams.get('port'), '--username', url.searchParams.get('user'),
            '--dbname', base, ...args], {
            env: { PATH: process.env.PATH, PGCONNECT_TIMEOUT: '5' }, input, timeout: 20000, maxBuffer: 8 << 20
        });
        assert.equal(r.status, 0, programa + ' no completó el corte');
        return r.stdout;
    }
    const volcado = ejecutar('pg_dump', plan.origen.base, ['--format=custom']);
    try {
        ejecutar('pg_restore', plan.copia.base, ['--single-transaction', '--no-owner', '--no-privileges'], volcado);
    } finally {
        volcado.fill(0);
    }
}

async function preparar(t, ampliado, verificar) {
    const anterior = process.env;
    process.env = { ...anterior, NODE_ENV: 'test', PANEL_HABILITADO: 'false' };
    t.after(() => { process.env = anterior; });
    await conBasesPostgres(['origen', 'copia', 'uno', 'dos'], async (pools, plan) => {
        const { origen, copia } = pools;
        const { rows: [red] } = await origen.query(
            "SELECT inet_server_addr() IS NULL AND current_setting('listen_addresses')='' AS aislado");
        assert.ok(red.aislado);
        process.env.CONTROL_DATABASE_URL = plan.origen.url;
        await ejecutarMigracionesControl();
        if (ampliado) {
            await ejecutarMigracionesPlataforma({
                planes: true, suscripciones: true, pruebas: true, cobros: true, altas: true, soporte: true
            });
            await origen.query("INSERT INTO plataforma_identidad (id, usuario, password_hash) VALUES ($1,'ensayo','')",
                [randomUUID()]);
        }
        for (const slug of ['uno', 'dos']) {
            const id = randomUUID();
            const version = await ejecutarMigracionesEnPool(pools[slug]);
            assert.equal(version, 30);
            await pools[slug].query("INSERT INTO usuarios (tenant_id, nombre, nombre_usuario, rol, pin_o_password) " +
                "VALUES ($1, 'Titular', 'titular', 'propietario', '')", [id]);
            await origen.query('INSERT INTO control_tenants (tenant_id,nombre,slug,database_name,schema_version,estado) ' +
                'VALUES ($1,$2,$2,$3,$4,$5)', [id, slug, plan[slug].base, version,
                ampliado && slug === 'dos' ? 'suspendido' : 'activo']);
        }
        await origen.query("INSERT INTO control_tenants (tenant_id,nombre,slug,database_name,schema_version,estado) " +
            "VALUES ($1,'Archivo','archivo',$2,30,'archivado')", [randomUUID(), plan.origen.base + '_retirada']);
        copiar(plan);
        const ejecutar = (...args) => conciliarControl([plan.copia.base, ...args]);
        await verificar({ pools, plan, origen, copia, ejecutar });
    });
}

async function activos(plan) {
    const urlAnterior = process.env.CONTROL_DATABASE_URL;
    try {
        process.env.CONTROL_DATABASE_URL = plan.url;
        assert.equal(await obtenerTenantPorSlug('archivo'), null);
        const filas = await listarTenantsActivos();
        for (const f of filas) assert.equal((await obtenerTenantPorSlug(f.slug)).tenant_id, f.tenant_id);
        return filas.map(f => f.slug).sort();
    } finally {
        process.env.CONTROL_DATABASE_URL = urlAnterior;
    }
}

const filas = async db => (await db.query('SELECT * FROM control_tenants ORDER BY tenant_id')).rows;

for (const ampliado of [false, true]) {
    test('D07 · lectura, aplicación y reversión del control ' + (ampliado ? 'ampliado' : 'mínimo'), opciones, async t => {
        await preparar(t, ampliado, async ({ origen, copia, plan, ejecutar }) => {
            const inicio = await filas(origen);
            const esperados = ampliado ? ['uno'] : ['dos', 'uno'];
            const tablas = (await copia.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'")).rows[0].n;
            assert.equal(tablas, ampliado ? 18 : 1);
            assert.deepEqual(await activos(plan.origen), esperados);
            assert.deepEqual(await activos(plan.copia), []);
            const previo = await ejecutar('--comprobar');
            assert.deepEqual([previo.registros, previo.bases, previo.cambios, previo.vinculada], [3, 2, 0, false]);
            assert.deepEqual(await filas(copia), inicio);
            const cambio = await ejecutar('--apply', previo.huella);
            assert.deepEqual([cambio.cambios, cambio.vinculada], [3, true]);
            assert.deepEqual(await activos(plan.copia), esperados);
            assert.deepEqual(await activos(plan.origen), esperados);
            const { rows: [r] } = await copia.query("SELECT 'control_tenants'::regclass::oid AS actual");
            assert.deepEqual(await filas(copia), inicio.map(n => ({ ...n, registro_oid: r.actual })));
            assert.equal((await ejecutar('--apply', previo.huella)).cambios, 0);
            assert.equal((await ejecutar('--revertir', previo.huella)).cambios, 3);
            assert.deepEqual(await activos(plan.copia), []);
            assert.equal((await ejecutar('--revertir', previo.huella)).cambios, 0);
            assert.deepEqual(await filas(copia), inicio);
            assert.deepEqual(await filas(origen), inicio);
            t.diagnostic('Vínculos D07 · tablas=' + tablas + ' activos en copia=0/' + esperados.length + '/0');
        });
    });
}

test('D07 · rechaza divergencias, bloqueos, otra operativa y una autorización caducada', opciones, async t => {
    await preparar(t, true, async ({ pools, origen, copia, plan, ejecutar }) => {
        const inicio = await filas(origen);
        const { huella } = await ejecutar('--comprobar');
        const aplicar = () => ejecutar('--apply', huella);
        await assert.rejects(conciliarControl([plan.origen.base, '--apply', huella]), /Copia de prueba/);
        process.env.PANEL_HABILITADO = 'true';
        await assert.rejects(aplicar(), /panel debe estar cerrado/);
        process.env.PANEL_HABILITADO = 'false';
        await assert.rejects(ejecutar('--apply', '0'.repeat(64)), /huella/);

        const ocupado = await origen.connect();
        try {
            await ocupado.query('BEGIN');
            await ocupado.query('LOCK TABLE control_tenants IN ROW EXCLUSIVE MODE');
            await assert.rejects(aplicar(), { code: '55P03' });
        } finally {
            await ocupado.query('ROLLBACK');
            ocupado.release();
        }
        const uno = inicio.find(n => n.slug === 'uno');
        const dos = inicio.find(n => n.slug === 'dos');
        await pools.dos.query('UPDATE usuarios SET tenant_id=$1 WHERE tenant_id=$2', [uno.tenant_id, dos.tenant_id]);
        await assert.rejects(aplicar(), /otro negocio/);
        await pools.dos.query('UPDATE usuarios SET tenant_id=$1 WHERE tenant_id=$2', [dos.tenant_id, uno.tenant_id]);
        await pools.dos.query('INSERT INTO dispositivo_pruebas_usadas (tenant_id,device_id,hash_desafio,expira_en) ' +
            "VALUES ($1,1,'ensayo',now())", [uno.tenant_id]);
        await assert.rejects(aplicar(), /otro negocio/);
        await pools.dos.query('UPDATE dispositivo_pruebas_usadas SET tenant_id=$1 WHERE tenant_id=$2',
            [dos.tenant_id, uno.tenant_id]);
        await copia.query("UPDATE control_tenants SET registro_oid='control_tenants'::regclass::oid WHERE slug='dos'");
        await assert.rejects(aplicar(), /distintos registros/);
        await copia.query("UPDATE control_tenants SET registro_oid=$1 WHERE slug='dos'", [dos.registro_oid]);
        await copia.query("UPDATE control_tenants SET estado='activo' WHERE slug='dos'");
        await assert.rejects(aplicar(), /difiere/);
        await copia.query("UPDATE control_tenants SET estado='suspendido' WHERE slug='dos'");
        for (const db of [origen, copia]) {
            await db.query("UPDATE control_tenants SET schema_version=29 WHERE slug='uno'");
        }
        await assert.rejects(aplicar(), /historial/);
        for (const db of [origen, copia]) {
            await db.query("UPDATE control_tenants SET schema_version=30 WHERE slug='uno'");
        }
        // Un cambio idéntico en ambos controles invalida el plan anterior.
        for (const db of [origen, copia]) {
            await db.query("UPDATE control_tenants SET estado='suspendido' WHERE slug='uno'");
        }
        await assert.rejects(aplicar(), /huella/);
        for (const db of [origen, copia]) {
            await db.query("UPDATE control_tenants SET estado='activo' WHERE slug='uno'");
        }
        assert.equal((await ejecutar('--comprobar')).huella, huella);
        await origen.query("UPDATE plataforma_identidad SET estado='bloqueada' WHERE titular");
        await assert.rejects(aplicar(), /difiere/);
        await copia.query("UPDATE plataforma_identidad SET estado='bloqueada' WHERE titular");
        // El mismo estado final no iguala los dos eventos de auditoría independientes.
        const evento = async db => (await db.query("SELECT id FROM plataforma_eventos WHERE operacion='bloquear'")).rows;
        const auditoria = await evento(origen);
        const replica = await evento(copia);
        assert.equal(auditoria.length, 1);
        assert.equal(replica.length, 1);
        assert.notEqual(auditoria[0].id, replica[0].id);
        await assert.rejects(aplicar(), /difiere/);
        await copia.query("INSERT INTO plataforma_sesiones (resumen,actor,mfa_en,actividad_en) " +
            "SELECT 'ensayo', id, now(), now() FROM plataforma_identidad");
        await assert.rejects(ejecutar('--comprobar'), /sesiones/);
        assert.deepEqual(await filas(copia), inicio);
        assert.deepEqual(await filas(origen), inicio);
    });
});

test('D07 · un fallo en la segunda fila revierte también la primera', opciones, async t => {
    await preparar(t, false, async ({ origen, copia, plan, ejecutar }) => {
        const inicio = await filas(origen);
        const { huella } = await ejecutar('--comprobar');
        const { registro_oid, slug } = inicio[1];
        assert.match(slug, /^(uno|dos|archivo)$/);
        assert.ok(Number.isInteger(registro_oid));
        await copia.query("ALTER TABLE control_tenants ADD CONSTRAINT simular_fallo CHECK (slug <> '" +
            slug + "' OR registro_oid = " + registro_oid + "::oid)");
        await assert.rejects(ejecutar('--apply', huella), { code: '23514', constraint: 'simular_fallo' });
        assert.deepEqual(await filas(copia), inicio);
        assert.deepEqual(await filas(origen), inicio);
        assert.deepEqual(await activos(plan.copia), []);
    });
});
