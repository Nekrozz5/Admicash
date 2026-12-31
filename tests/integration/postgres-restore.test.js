const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { chmod, mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { Readable } = require('node:stream');
const { setTimeout: esperar } = require('node:timers/promises');
const { Pool, Client } = require('pg');
const { S3Client, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
const { conBasesPostgres, urlPruebas, contextoOperativo } = require('../postgres-fixture');
const { cerrarCaja } = require('../../server/repositories/cajas.repo');
const { negocioDeSedes, verificarHistorial, prepararVersion, actualizar, abrirCaja } = require('../fixtures/migrations');
const { ejecutarMigracionesControl, ejecutarMigracionesPlataforma } = require('../../database/migraciones-control');
const { ejecutarControl } = require('../../scripts/control-recovery');
const { crearVigilancia } = require('../../scripts/lib/comprobantes-copias');
const { crearSeguimiento } = require('../../scripts/lib/actividad-respaldo');
const { instalarSenalEnPrueba, leerSenal } = require('../../scripts/lib/senal-respaldo');
const { gestionarTurnos } = require('../../scripts/senal-turnos');
const { copiarAlCorte } = require('../../scripts/recovery-snapshot');
const { autorizarRecuperacion } = require('../../scripts/autorizar-recuperacion');
const { instalarInvitacionesEnPool, instalarSucursalesEnPool } = require('../../database/migraciones-tenant');
const { ejecutarRespaldos, ejecutarPgDump, prepararConexion, iniciarRespaldosAutomaticos } = require('../../scripts/backup-postgres');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { crearTokenSesion, verificarTokenSesion } = require('../../server/lib/sesion');
const { ejecutarConContextoTenant } = require('../../server/tenancy/tenant-context');
const { obtenerTenantPorSlug, obtenerPoolTenant } = require('../../server/tenancy/tenant-registry');
const { ensayarCopia, validarRestauracion } = require('../../scripts/restore-postgres');

const a = 'cafeteria';

async function duplicar(plan, destino, origen = a) {
    const dir = await mkdtemp(join(tmpdir(), 'sesion-restaurada-'));
    try {
        const archivo = join(dir, 'corte.dump');
        const salida = await prepararConexion(plan[origen].url, dir);
        const entrada = await prepararConexion(plan[destino].url, await mkdtemp(join(dir, 'entrada-')));
        await ejecutarPgDump(archivo, salida.env, salida.datosSensibles);
        await promisify(execFile)('pg_restore', ['--dbname', entrada.database, '--no-password',
            '--single-transaction', '--no-owner', '--no-privileges', archivo], { env: entrada.env });
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

test('el control migrado fija la base una sola vez y su copia lógica no habilita negocios', async t => {
    if (!urlPruebas().searchParams.get('host')?.startsWith('/')) return t.skip('Requiere socket privado.');
    await conBasesPostgres(['control', 'uno', 'dos', 'duplicado'], async ({ control }, plan) => {
        process.env.CONTROL_DATABASE_URL = plan.control.url;
        await control.query(`CREATE TABLE control_tenants (
            tenant_id UUID PRIMARY KEY, slug text UNIQUE, nombre text, database_name text, estado text)`);
        await control.query(`INSERT INTO control_tenants VALUES (gen_random_uuid(), 'uno', 'Uno', $1, 'activo')`,
            [plan.uno.base]);
        await ejecutarMigracionesControl();
        const inicial = await obtenerTenantPorSlug('uno');
        assert.ok(inicial.base_oid && inicial.generacion_acceso);
        await duplicar(plan, 'duplicado', 'control');
        process.env.CONTROL_DATABASE_URL = plan.duplicado.url;
        await ejecutarMigracionesControl();
        assert.equal(await obtenerTenantPorSlug('uno'), null);
        process.env.CONTROL_DATABASE_URL = plan.control.url;
        await control.query('UPDATE control_tenants SET database_name=$1 WHERE slug=$2', [plan.dos.base, 'uno']);
        process.env.TENANT_DATABASE_URLS_JSON = JSON.stringify({ uno: plan.dos.url });
        await ejecutarMigracionesControl();
        const cambiado = await obtenerTenantPorSlug('uno');
        assert.equal(cambiado.base_oid, inicial.base_oid);
        assert.equal(cambiado.generacion_acceso, inicial.generacion_acceso);
        await assert.rejects(obtenerPoolTenant(cambiado), { status: 503 });
    });
});

test('una restauración no rehabilita accesos ni cambia el turno del vecino', async t => {
    if (!urlPruebas().searchParams.get('host')?.startsWith('/')) return t.skip('Requiere socket privado.');
    const anterior = process.env;
    process.env = { ...anterior, SESSION_SECRET: randomUUID() };
    t.after(() => { process.env = anterior; });
    await conBasesPostgres(['control', a, 'vecino', 'copia', 'actual', 'final'], async (pools, plan) => {
        process.env.CONTROL_DATABASE_URL = plan.control.url;
        const apuntar = base => {
            process.env.TENANT_DATABASE_URLS_JSON = JSON.stringify({ [a]: plan[base].url, vecino: plan.vecino.url });
        };
        apuntar(a);
        await ejecutarMigracionesControl();
        for (const slug of [a, 'vecino']) await prepararNegocio(pools, plan, slug, 30);
        const tenant = await obtenerTenantPorSlug(a);
        const tenantId = tenant.tenant_id;
        const cajero = { tenantId, id: 2, nombre: 'Caja', rol: 'user', deviceId: 1 };
        const titular = { tenantId, id: 1, nombre: 'Titular', rol: 'propietario' };
        const otra = await crearTokenSesion({ ...cajero, tenantId: (await obtenerTenantPorSlug('vecino')).tenant_id });
        const turnos = await pools.vecino.query('SELECT * FROM cajas');
        const tokens = [await crearTokenSesion(cajero), await crearTokenSesion(titular)];
        for (const token of tokens) assert.ok(await verificarTokenSesion(token));
        await duplicar(plan, 'copia');
        await pools[a].query("UPDATE dispositivos_pos SET estado='revocado', revocado_en=now() WHERE id=1");
        await pools[a].query('UPDATE usuarios SET activo=0 WHERE id=2');
        await pools[a].query('UPDATE sesiones_admin SET revocada_en=now() WHERE usuario_id=1');
        for (const token of tokens) assert.equal(await verificarTokenSesion(token), null);
        const vigente = await crearTokenSesion(titular);
        assert.ok(await verificarTokenSesion(vigente));
        apuntar('copia');
        for (const token of tokens) {
            const valida = await ejecutarConContextoTenant({ tenant, tenantId, pool: pools.copia },
                () => verificarTokenSesion(token));
            assert.ok(!valida, 'la copia antigua rehabilitó una sesión revocada');
            assert.equal(await verificarTokenSesion(token), null);
        }
        await assert.rejects(obtenerPoolTenant(tenant), { status: 503 });
        await assert.rejects(crearTokenSesion(titular), { status: 503 });
        await assert.rejects(ejecutarConContextoTenant({ tenant, tenantId, pool: pools.copia },
            () => crearTokenSesion(cajero)), { status: 503 });
        const autorizar = nombre => autorizarRecuperacion([a, plan[nombre].base, '--apply']);
        const estado = valor => pools.control.query('UPDATE control_tenants SET estado=$2 WHERE tenant_id=$1',
            [tenantId, valor]);
        await assert.rejects(autorizar('copia'), /suspendido/);
        await estado('suspendido');
        await assert.rejects(autorizar('vecino'), /sin asignar/);
        await assert.rejects(autorizar('copia'), /diferencias/);
        await duplicar(plan, 'actual');
        const base = pools.actual;
        await base.query('UPDATE insumos SET stock_actual=stock_actual+1 WHERE id=1');
        await assert.rejects(autorizar('actual'), /diferencias/);
        await base.query('UPDATE insumos SET stock_actual=stock_actual-1 WHERE id=1');
        await base.query("SELECT nextval('usuarios_id_seq')");
        await assert.rejects(autorizar('actual'), /diferencias/);
        await base.query("SELECT setval('usuarios_id_seq', 2, true)");
        await base.query('ALTER TABLE costos_servicios DISABLE TRIGGER costos_servicios_inmutables');
        await assert.rejects(autorizar('actual'), /diferencias/);
        await base.query('ALTER TABLE costos_servicios ENABLE TRIGGER costos_servicios_inmutables');
        const antes = await autorizarRecuperacion([a, plan.actual.base]);
        assert.equal(antes.aplicado, false);
        await pools[a].query(`INSERT INTO movimientos (caja_id, usuario_id, tipo, subtotal_bruto, monto,
            metodo_pago, monto_efectivo) VALUES (1, 1, 'ingreso', 10, 10, 'efectivo', 10)`);
        await pools[a].query(`INSERT INTO movimientos_pagos (movimiento_id, metodo_pago, monto)
            VALUES (2, 'efectivo', 10)`);
        await assert.rejects(autorizar('actual'), /diferencias/);
        await duplicar(plan, 'final');
        assert.equal((await autorizar('final')).aplicado, true);
        assert.equal(await obtenerTenantPorSlug(a), null);
        await estado('activo');
        await ejecutarMigracionesControl();
        const nuevo = await obtenerTenantPorSlug(a);
        assert.notEqual(nuevo.generacion_acceso, tenant.generacion_acceso);
        assert.equal(nuevo.database_name, plan.final.base);
        await assert.rejects(obtenerPoolTenant(nuevo), { status: 503 });
        apuntar('final');
        assert.equal(await verificarTokenSesion(vigente), null);
        for (const token of tokens) assert.equal(await verificarTokenSesion(token), null);
        await assert.rejects(crearTokenSesion(cajero), { status: 401 });
        const ingreso = await crearTokenSesion(titular);
        assert.ok(await verificarTokenSesion(ingreso));
        await pools.control.query('UPDATE control_tenants SET generacion_acceso=gen_random_uuid() WHERE tenant_id=$1', [tenantId]);
        assert.equal(await verificarTokenSesion(ingreso), null);
        assert.ok(await verificarTokenSesion(otra));
        assert.deepEqual((await pools.vecino.query('SELECT * FROM cajas')).rows, turnos.rows);
    });
});

async function prepararNegocio(pools, plan, slug, version) {
    const db = pools[slug];
    const tenant = randomUUID();
    const historial = await prepararVersion(db, version === 29 ? 29 : 11);
    await db.query('INSERT INTO configuracion_negocio (id, nombre_negocio, emite_factura) VALUES (1, $1, $2)',
        [slug, Number(slug === a)]);
    await db.query(`INSERT INTO usuarios (tenant_id, nombre, nombre_usuario, rol, pin_o_password)
        VALUES ($1,'Titular','titular','propietario',''), ($1,$2,'operador','user','')`, [tenant, slug]);
    await db.query('INSERT INTO cajas_fisicas (nombre) VALUES ($1)', [slug]);
    await db.query('INSERT INTO cajas (usuario_id, caja_fisica_id, monto_inicial) VALUES (2, 1, 100)');
    const importe = slug === a ? 30 : 70;
    const documento = version === 29 ? ['recibo', null, null, ''] : ['factura', slug, '1', 'prueba-' + slug];
    await db.query(`INSERT INTO movimientos (caja_id, usuario_id, tipo, subtotal_bruto, monto, metodo_pago,
            monto_efectivo, monto_qr, tipo_comprobante, fiscal_ambito, nro_factura, cuf_autorizacion)
        VALUES (1, 2, 'ingreso', $1, $1, 'mixto', 10, $2, $3, $4, $5, $6)`,
    [importe, importe - 10, ...documento]);
    await db.query(`INSERT INTO movimientos_pagos (movimiento_id, metodo_pago, monto)
        VALUES (1, 'efectivo', 10), (1, 'qr', $1)`, [importe - 10]);
    await db.query("INSERT INTO productos (nombre, precio, costo, tipo_inventario) VALUES ($1,$2,2,'receta')", [slug, importe / 2]);
    await db.query(`INSERT INTO detalle_movimientos (movimiento_id, producto_id, cantidad, precio_unitario, costo_unitario, subtotal)
        VALUES (1, 1, 2, $1, 2, $2)`, [importe / 2, importe]);
    const saldo = slug === a ? 8 : 40;
    await db.query(`INSERT INTO insumos (nombre, unidad_medida, stock_actual, costo_por_unidad)
        VALUES ($1, 'unidades', $2, 2)`, [slug, saldo]);
    await db.query(`INSERT INTO movimientos_insumos (insumo_id, movimiento_id, tipo, cantidad, stock_resultante,
            costo_unitario, costo_promedio_resultante, monto_total_compra)
        VALUES (1,NULL,'compra',$1,$1,2,2,$2), (1,1,'consumo_venta',2,$3,2,2,0)`, [saldo + 2, (saldo + 2) * 2, saldo]);

    if (version === 30) {
        await actualizar(db, historial);
        if (slug === a) await instalarInvitacionesEnPool(db);
        await db.query("UPDATE productos SET codigo_barras = '000123', codigo_producto_fiscal = $1 WHERE id = 1", [slug]);
        await db.query(`INSERT INTO productos (nombre, precio, activo, codigo_barras)
            VALUES ('Baja', 2, 0, $1), ('Alta', 2, 1, upper($1)), ('Sin código', 2, 1, NULL)`, [slug]);
    }
    await db.query("INSERT INTO cajas_fisicas (nombre, activa) VALUES ('Retirada', 0)");
    await db.query(`INSERT INTO dispositivos_pos (tenant_id, nombre, clave_publica, estado, creado_por)
        VALUES ($1, $2, 'sintética', 'activo', 1)`, [tenant, slug]);
    await db.query(`INSERT INTO costos_servicios (tenant_id, nombre, mes, tipo, centavos, usuario_id)
        VALUES ($1, 'Luz', '2026-12-01', 'fijo', $2, 1)`, [tenant, importe * 100]);
    await pools.control.query(`INSERT INTO control_tenants (tenant_id, nombre, slug, database_name, schema_version)
        VALUES ($1, $2, $2, $3, $4)`, [tenant, slug, plan[slug].base, version]);
}

// Inventario del corte independiente de las consultas del restaurador. Solo datos sintéticos.
async function inventario(db, version) {
    const datos = { historial: await verificarHistorial(db, version) };
    for (const tabla of ['configuracion_negocio', 'usuarios', 'dispositivos_pos', 'solicitudes_fiscales',
        'cajas_fisicas', 'cajas', 'productos', 'movimientos', 'movimientos_pagos', 'detalle_movimientos',
        'insumos', 'movimientos_insumos', 'costos_servicios']) {
        datos[tabla] = (await db.query(`SELECT * FROM public.${tabla} ORDER BY id`)).rows;
    }
    datos.extensiones = (await db.query('SELECT extname, extversion FROM pg_extension ORDER BY extname')).rows;
    datos.invitaciones = (await db.query("SELECT to_regclass('public.invitaciones_primer_propietario') IS NOT NULL AS existe")).rows[0].existe;
    return datos;
}

function almacenamientoLocal(t, alGuardar) {
    const objetos = new Map();
    t.mock.method(S3Client.prototype, 'send', async comando => {
        const { Key, Body, ChecksumSHA256, VersionId } = comando.input;
        if (comando instanceof PutObjectCommand) {
            const bloques = [];
            for await (const bloque of Body) bloques.push(bloque);
            const bytes = Buffer.concat(bloques);
            assert.equal(bytes.subarray(0, 5).toString(), 'PGDMP');
            assert.equal(createHash('sha256').update(bytes).digest('base64'), ChecksumSHA256);
            const objeto = { bytes, ChecksumSHA256, VersionId: randomUUID(), Metadata: comando.input.Metadata };
            objetos.set(Key, objeto);
            await alGuardar?.(Key, objeto);
            return { VersionId: objeto.VersionId, ChecksumSHA256 };
        }
        assert.ok(comando instanceof GetObjectCommand);
        assert.equal(comando.input.ChecksumMode, 'ENABLED');
        const objeto = objetos.get(Key);
        assert.equal(VersionId, objeto.VersionId);
        return { ServerSideEncryption: 'AES256', ContentLength: objeto.bytes.length, ...objeto,
            VersionId: objeto.versionDevuelta ?? VersionId, Body: Readable.from([objeto.bytes]) };
    });
    return objetos;
}

test('D08 · rechaza un estado ausente, compartido, anidado o enlazado antes de conectar', async t => {
    const anterior = process.env;
    const dir = await mkdtemp(join(tmpdir(), 'estado-d08-'));
    t.after(async () => {
        process.env = anterior;
        await rm(dir, { recursive: true, force: true });
    });
    const estado = join(dir, 'estado');
    process.env = { NODE_ENV: 'test', BACKUP_S3_BUCKET: 'prueba-local', AWS_REGION: 'us-east-2',
        BACKUP_DIR: join(dir, 'trabajo') };
    await assert.rejects(iniciarRespaldosAutomaticos(), /BACKUP_STATE_DIR/);
    process.env.BACKUP_STATE_DIR = estado;
    await assert.rejects(ejecutarRespaldos('--actividad'), { code: 'ENOENT' });
    assert.deepEqual(await readdir(dir), []);
    await mkdir(estado, { mode: 0o700 });
    await chmod(estado, 0o755);
    await assert.rejects(iniciarRespaldosAutomaticos(), /privado/);
    await chmod(estado, 0o700);
    await symlink(estado, join(dir, 'alias'));
    for (const trabajo of [estado, dir, join(estado, 'temporal'), join(dir, 'alias')]) {
        process.env.BACKUP_DIR = trabajo;
        await assert.rejects(iniciarRespaldosAutomaticos(), /Separa|alias/);
    }
    assert.deepEqual(await readdir(estado), []);
});

test('D08 · instalación separada de avisos, con corte anterior y un solo negocio activo por operación', async t => {
    if (!urlPruebas().searchParams.get('host')?.startsWith('/')) return t.skip('Requiere socket privado.');
    const piloto = 'piloto-1';
    await conBasesPostgres(['control', a, piloto, 'copia'], async (pools, plan) => {
        process.env.CONTROL_DATABASE_URL = plan.control.url;
        process.env.TENANT_DATABASE_URLS_JSON = JSON.stringify({ [a]: plan[a].url, [piloto]: plan[piloto].url });
        await ejecutarMigracionesControl();
        await prepararNegocio(pools, plan, piloto, 30);
        await negocioDeSedes(pools, plan, a);
        const desde = new Date(Date.now() - 5000).toISOString();
        const ejecutar = (slug, opciones = {}) => gestionarTurnos({ slug, piloto, desde, mantenimiento: pools[slug], ...opciones });
        const estado = slug => ejecutar(slug, { desde: undefined });
        await assert.rejects(estado('tresaromas'), /pareja/);
        await assert.rejects(ejecutar(piloto), /copia previa/);
        await pools.control.query('UPDATE control_tenants SET ultimo_backup_exitoso=now() WHERE slug IN ($1,$2)', [a, piloto]);
        await assert.rejects(ejecutar(piloto, { desde: '2020-01-01T00:00:00.000Z' }), /copia previa/);
        await assert.rejects(ejecutar(piloto, { mantenimiento: pools[a] }), /incompatibles/);
        await assert.rejects(ejecutar(piloto), /rol de mantenimiento/);
        for (const slug of [piloto, a]) {
            const app = await obtenerPoolTenant(await obtenerTenantPorSlug(slug));
            await app.query('SET ROLE pg_read_all_data');
            assert.equal(await estado(slug), 'ausente');
            const ocupada = await pools[slug].connect();
            try {
                await ocupada.query('BEGIN');
                await ocupada.query('LOCK TABLE public.cajas IN ROW EXCLUSIVE MODE');
                await assert.rejects(ejecutar(slug), { code: '55P03' });
            } finally {
                await ocupada.query('ROLLBACK');
                ocupada.release();
            }
            assert.equal(await estado(slug), 'ausente');
            assert.equal(await ejecutar(slug), 'creada');
            assert.equal(await ejecutar(slug), 'instalada');
            assert.equal(await estado(slug), 'instalada');
            assert.equal(await leerSenal(pools[slug]), null);
            if (slug === piloto) assert.equal(await estado(a), 'ausente');
        }
        // La función y el disparador deben sobrevivir a pg_dump y pg_restore.
        await duplicar(plan, 'copia', piloto);
        const avisos = [];
        const escucha = await pools.copia.connect();
        const escritura = await pools.copia.connect();
        try {
            escucha.on('notification', e => avisos.push([e.channel, e.payload]));
            await escucha.query('LISTEN d08_turno');
            const cierre = "UPDATE cajas SET estado='cerrada', fecha_cierre=now() WHERE id=1";
            await escritura.query('BEGIN');
            await escritura.query(cierre);
            await escritura.query('ROLLBACK');
            await escucha.query('SELECT 1');
            assert.deepEqual(avisos, []);
            await escritura.query(cierre);
            await escucha.query('SELECT 1');
            assert.deepEqual(avisos, [['d08_turno', '']]);
            await escritura.query(`UPDATE cajas SET estado='abierta', fecha_cierre=NULL,
                veces_reabierta=veces_reabierta+1, historial_reaperturas='ensayo' WHERE id=1`);
            await escucha.query('SELECT 1');
            assert.equal(avisos.length, 2);
            await escritura.query(cierre);
            await escritura.query('INSERT INTO cajas(usuario_id,caja_fisica_id,monto_inicial) VALUES (2,1,100)');
            await escucha.query('SELECT 1');
            assert.deepEqual(avisos, Array(4).fill(['d08_turno', '']));
        } finally {
            escucha.release(true);
            escritura.release(true);
        }
        await pools[piloto].query('ALTER TABLE public.cajas DISABLE TRIGGER d08_turno');
        await assert.rejects(ejecutar(piloto), /Conflicto/);
        await pools.control.query("UPDATE control_tenants SET estado='suspendido' WHERE slug=$1", [piloto]);
        await assert.rejects(ejecutar(piloto), /activo/);
    });
});

test('D08 · rondas por actividad de 15 minutos y avisos de turno confirmados por PostgreSQL', async t => {
    if (!process.env.POSTGRES_TEST_URL || !urlPruebas().searchParams.get('host')?.startsWith('/')) {
        return t.skip('Se requiere PostgreSQL desechable por socket privado.');
    }
    const anterior = process.env;
    const dir = await mkdtemp(join(tmpdir(), 'turnos-'));
    t.after(async () => {
        process.env = anterior;
        await rm(dir, { recursive: true, force: true });
    });
    process.env = { PATH: anterior.PATH, NODE_ENV: 'test', POSTGRES_TEST_URL: anterior.POSTGRES_TEST_URL,
        TMPDIR: dir, BACKUP_DIR: join(dir, 'trabajo'), BACKUP_STATE_DIR: join(dir, 'estado'),
        BACKUP_S3_BUCKET: 'prueba-local', AWS_REGION: 'us-east-2',
        AWS_EC2_METADATA_DISABLED: 'true', PG_POOL_MAX: '1' };
    await mkdir(process.env.BACKUP_STATE_DIR, { mode: 0o700 });
    const eventos = [], alertas = [];
    t.mock.method(console, 'log', linea => eventos.push(JSON.parse(linea)));
    let alSubir, ciclo, detenida;
    const objetos = almacenamientoLocal(t, async (key, objeto) => {
        if (key.startsWith(a + '/') && alSubir) {
            const accion = alSubir;
            alSubir = null;
            await accion(objeto);
        }
    });
    const opciones = {
        aviso: (motivo, slug) => alertas.push({ motivo, slug }),
        programar(fn, ms) {
            assert.equal(ms, 900_000);
            ciclo = fn;
            return 1;
        },
        cancelar(id) { if (id === 1) detenida = true; }
    };
    async function esperarEventos(cantidad) {
        for (let i = 0; i < 500 && eventos.length < cantidad; i++) await esperar(10);
        assert.equal(eventos.length, cantidad, JSON.stringify(alertas));
        return eventos.splice(0).map(e => [e.tenant, e.estado]).sort();
    }
    const b = 'tresaromas';
    await conBasesPostgres(['control', a, b], async (pools, bases) => {
        process.env.CONTROL_DATABASE_URL = bases.control.url;
        process.env.TENANT_DATABASE_URLS_JSON = JSON.stringify({ [a]: bases[a].url, [b]: bases[b].url });
        await ejecutarMigracionesControl();
        const contextos = {};
        for (const slug of [a, b]) {
            const { tenantId } = await negocioDeSedes(pools, bases, slug, { otro: slug === b });
            contextos[slug] = contextoOperativo(pools[slug], slug, tenantId);
            await instalarSenalEnPrueba(pools[slug], tenantId);
        }
        const negocio = pools[a];
        let inventarios = 0;
        const query = Client.prototype.query;
        t.mock.method(Client.prototype, 'query', function (sql, ...args) {
            if (typeof sql === 'string' && sql.includes('DECLARE inventario_filas')) inventarios++;
            return query.call(this, sql, ...args);
        });
        let vigilancia = await iniciarRespaldosAutomaticos(opciones);
        try {
            assert.deepEqual(await esperarEventos(2), [[a, 'ok'], [b, 'ok']]);
            assert.ok(inventarios > 0);
            inventarios = 0;
            await assert.rejects(iniciarRespaldosAutomaticos(opciones), /Ya hay un vigilante/);
            await ciclo();
            assert.deepEqual(await esperarEventos(2), [[a, 'sin_cambios'], [b, 'sin_cambios']]);
            assert.equal(inventarios, 0);
            assert.equal(objetos.size, 2);
            // El cambio de turno ocurre durante una subida que aún no ha sido confirmada.
            alSubir = () => ejecutarConContextoTenant(contextos[a], () => cerrarCaja(1, 110, 2, 20));
            await negocio.query('UPDATE productos SET precio=precio+1 WHERE id=1');
            await ciclo();
            assert.deepEqual(await esperarEventos(3), [[a, 'ok'], [a, 'ok'], [b, 'sin_cambios']]);
            assert.equal(objetos.size, 4);
            await negocio.query('INSERT INTO cajas (usuario_id,caja_fisica_id,monto_inicial) VALUES (2,1,100)');
            assert.deepEqual(await esperarEventos(1), [[a, 'ok']]);
            await vigilancia.cerrar();
            assert.equal(detenida, true);
            await ejecutarConContextoTenant(contextos[a], () => cerrarCaja(2, 100, 2, 0));
            // Reconstruir la vigilancia sin el aviso del último cierre.
            vigilancia = await iniciarRespaldosAutomaticos(opciones);
            assert.deepEqual(await esperarEventos(2), [[a, 'ok'], [b, 'sin_cambios']]);
            assert.deepEqual(alertas, []);
            await negocio.query('UPDATE productos SET precio=precio+1 WHERE id=1');
            alSubir = objeto => { objeto.VersionId = null; };
            await ciclo();
            assert.deepEqual(await esperarEventos(1), [[b, 'sin_cambios']]);
            for (let i = 0; i < 300 && !alertas.length; i++) await esperar(10);
            assert.deepEqual(alertas, [{ motivo: 'conciliar_subida', slug: a }]);
            await pools[b].query('UPDATE productos SET precio=precio+1 WHERE id=1');
            await ciclo();
            assert.deepEqual(await esperarEventos(1), [[b, 'ok']]);
            assert.equal(objetos.size, 8);
            await vigilancia.cerrar();
            alertas.length = 0;
            vigilancia = await iniciarRespaldosAutomaticos(opciones);
            assert.deepEqual(await esperarEventos(1), [[b, 'sin_cambios']]);
            assert.deepEqual(alertas, [{ motivo: 'conciliar_subida', slug: a }]);
            assert.equal(objetos.size, 8);
            const marcas = await readdir(process.env.BACKUP_STATE_DIR);
            assert.equal(marcas.filter(n => n.startsWith('.envio-')).length, 1);
            assert.equal(marcas.filter(n => n.startsWith('.actividad-')).length, 2);
            assert.equal(marcas.length, 3);
            assert.equal((await readdir(process.env.BACKUP_DIR)).some(n => n.startsWith('.envio-')), false);
            await vigilancia.cerrar();
            // Simular una intención de envío de la revisión previa en la ruta de trabajo.
            const pendiente = marcas.find(n => n.startsWith('.envio-'));
            await rename(join(process.env.BACKUP_STATE_DIR, pendiente), join(process.env.BACKUP_DIR, pendiente));
            alertas.length = 0;
            vigilancia = await iniciarRespaldosAutomaticos(opciones);
            assert.deepEqual(await esperarEventos(1), [[b, 'sin_cambios']]);
            assert.deepEqual(alertas, [{ motivo: 'conciliar_subida', slug: a }]);
            assert.equal(objetos.size, 8);
            await pools.control.query("UPDATE control_tenants SET estado='suspendido' WHERE slug=$1", [b]);
            await ciclo();
            assert.deepEqual(await esperarEventos(1), [[b, 'ok']]);
            await ciclo();
            assert.deepEqual(await esperarEventos(1), [[b, 'sin_cambios']]);
            assert.equal(objetos.size, 9);
            assert.deepEqual(alertas, [{ motivo: 'conciliar_subida', slug: a }]);
        } finally {
            await vigilancia.cerrar();
        }
    });
});

test('D08 · concilia una versión restaurada, conserva la intención y reanuda solo el negocio pendiente', async t => {
    if (!process.env.POSTGRES_TEST_URL || !urlPruebas().searchParams.get('host')?.startsWith('/')) {
        return t.skip('Se requiere PostgreSQL desechable por socket privado.');
    }
    const { conciliar } = require('../../scripts/conciliar-envio');
    const anterior = process.env;
    const dir = await mkdtemp(join(tmpdir(), 'conciliar-d08-'));
    const estado = join(dir, 'estado');
    t.after(async () => {
        process.env = anterior;
        await rm(dir, { recursive: true, force: true });
    });
    await mkdir(estado, { mode: 0o700 });
    process.env = { PATH: anterior.PATH, NODE_ENV: 'test', POSTGRES_TEST_URL: anterior.POSTGRES_TEST_URL,
        RESTORE_DATABASE_URL: anterior.POSTGRES_TEST_URL, TMPDIR: dir, BACKUP_DIR: join(dir, 'trabajo'),
        BACKUP_STATE_DIR: estado, PG_POOL_MAX: '1', BACKUP_S3_BUCKET: 'prueba-local',
        AWS_REGION: 'us-east-2', AWS_EC2_METADATA_DISABLED: 'true' };
    const b = 'tresaromas';
    const eventos = [], alertas = [];
    t.mock.method(console, 'log', linea => eventos.push(JSON.parse(linea)));
    let guardado;
    const objetos = almacenamientoLocal(t, (key, objeto) => {
        if (!guardado && key.startsWith(a + '/')) {
            guardado = objeto;
            throw new Error('Se perdió el acuse tras guardar la versión.');
        }
    });
    const opciones = { aviso: (motivo, slug) => alertas.push({ motivo, slug }) };
    await conBasesPostgres(['control', a, b], async (pools, bases) => {
        process.env.CONTROL_DATABASE_URL = bases.control.url;
        process.env.TENANT_DATABASE_URLS_JSON = JSON.stringify({ [a]: bases[a].url, [b]: bases[b].url });
        await ejecutarMigracionesControl();
        for (const slug of [a, b]) {
            const { tenantId } = await negocioDeSedes(pools, bases, slug, { otro: slug === b });
            await instalarSenalEnPrueba(pools[slug], tenantId);
        }
        const marcas = async () => (await pools.control.query(
            'SELECT slug, ultimo_backup_exitoso FROM public.control_tenants ORDER BY slug')).rows;
        let vigilancia = await iniciarRespaldosAutomaticos(opciones);
        try {
            for (let i = 0; i < 500 && (!alertas.length || !eventos.length); i++) await esperar(10);
            assert.deepEqual(alertas, [{ motivo: 'conciliar_subida', slug: a }]);
            assert.equal(objetos.size, 2);
            const pendiente = join(estado, (await readdir(estado)).find(n => n.startsWith('.envio-')));
            const texto = await readFile(pendiente, 'utf8');
            const { ejecucion } = JSON.parse(texto);
            const solicitud = { slug: a, ejecucion, versionId: guardado.VersionId, sonda: b, confirmado: true };
            await assert.rejects(conciliar(solicitud), /sin conciliar/);
            await vigilancia.cerrar();
            const antes = await marcas();
            for (const nombre of ['CONTROL_DATABASE_URL', 'RESTORE_DATABASE_URL']) {
                const valor = process.env[nombre];
                try {
                    delete process.env[nombre];
                    await assert.rejects(conciliar(solicitud), /sin conciliar/);
                    process.env[nombre] = ' ';
                    await assert.rejects(conciliar(solicitud), /sin conciliar/);
                    assert.equal(await readFile(pendiente, 'utf8'), texto);
                } finally {
                    process.env[nombre] = valor;
                }
            }
            for (const cambio of [{ confirmado: false }, { slug: b, sonda: a }, { versionId: 'null' },
                { ejecucion: '../fuera' }, { ejecucion: ejecucion.slice(0, -1) + (ejecucion.endsWith('f') ? '0' : 'f') }]) {
                await assert.rejects(conciliar({ ...solicitud, ...cambio }));
            }
            for (const cambio of [{ versionDevuelta: 'distinta' }, { ChecksumSHA256: 'incorrecta' },
                { ServerSideEncryption: 'otra' }, { bytes: Buffer.alloc(guardado.bytes.length) },
                { Metadata: { ...guardado.Metadata, corte: '2020-01-01T00:00:00.000Z' } },
                { Metadata: { ...guardado.Metadata, inventario: '0'.repeat(64) } }]) {
                const original = { ...guardado };
                Object.assign(guardado, cambio);
                await assert.rejects(conciliar(solicitud));
                assert.equal(await readFile(pendiente, 'utf8'), texto);
                for (const clave of Object.keys(cambio)) delete guardado[clave];
                Object.assign(guardado, original);
            }
            await pools[a].query('UPDATE productos SET precio=precio+1 WHERE id=1');
            const res = await conciliar(solicitud);
            assert.equal(res.resultado, 'envio_conciliado');
            assert.equal(res.autoriza_operar, false);
            assert.deepEqual(await marcas(), antes);
            await assert.rejects(conciliar(solicitud), { code: 'ENOENT' });
            const expediente = join(estado, (await readdir(estado)).find(n => n.startsWith('.conciliacion-')));
            assert.equal(await readFile(join(expediente, 'intencion.json'), 'utf8'), texto);
            const recibo = await readFile(join(expediente, 'verificacion.json'), 'utf8');
            assert.equal(createHash('sha256').update(recibo).digest('hex'), res.comprobante);
            assert.equal(JSON.parse(recibo).versionId, solicitud.versionId);
            assert.ok(eventos.some(e => e.evento === 'restauracion_verificada' && e.coincide));
            alertas.length = eventos.length = 0;
            vigilancia = await iniciarRespaldosAutomaticos(opciones);
            for (let i = 0; i < 500 && eventos.length < 2; i++) await esperar(10);
            assert.deepEqual(eventos.map(e => [e.tenant, e.estado]).sort(), [[a, 'ok'], [b, 'sin_cambios']]);
            assert.deepEqual(alertas, []);
            assert.equal(objetos.size, 3);
        } finally {
            await vigilancia.cerrar();
        }
    });
});

test('D08 · las rondas por actividad conservan el cierre y reanudan cada negocio por separado', async t => {
    if (!process.env.POSTGRES_TEST_URL || !urlPruebas().searchParams.get('host')?.startsWith('/')) {
        return t.skip('Se requiere PostgreSQL desechable por socket privado.');
    }
    const anterior = process.env;
    const dir = await mkdtemp(join(tmpdir(), 'actividad-'));
    t.after(async () => {
        process.env = anterior;
        await rm(dir, { recursive: true, force: true });
    });
    process.env = { PATH: anterior.PATH, NODE_ENV: 'test', POSTGRES_TEST_URL: anterior.POSTGRES_TEST_URL,
        TMPDIR: dir, BACKUP_DIR: join(dir, 'trabajo'), BACKUP_STATE_DIR: join(dir, 'estado'),
        BACKUP_S3_BUCKET: 'prueba-local', AWS_REGION: 'us-east-2',
        AWS_EC2_METADATA_DISABLED: 'true', PG_POOL_MAX: '1' };
    const estado = process.env.BACKUP_STATE_DIR;
    await mkdir(estado, { mode: 0o700 });
    let sinConfirmacion = false;
    const objetos = almacenamientoLocal(t, (key, objeto) => {
        if (sinConfirmacion && key.startsWith(a + '/')) objeto.VersionId = null;
    });
    const eventos = [];
    const errores = [];
    t.mock.method(console, 'error', linea => errores.push(JSON.parse(linea)));
    t.mock.method(console, 'log', linea => eventos.push(JSON.parse(linea)));
    const b = 'tresaromas';
    await conBasesPostgres(['control', a, b], async (pools, bases) => {
        process.env.CONTROL_DATABASE_URL = bases.control.url;
        process.env.TENANT_DATABASE_URLS_JSON = JSON.stringify({ [a]: bases[a].url, [b]: bases[b].url });
        await ejecutarMigracionesControl();
        const contextos = {};
        for (const slug of [a, b]) {
            const { tenantId } = await negocioDeSedes(pools, bases, slug, { otro: slug === b });
            contextos[slug] = contextoOperativo(pools[slug], slug, tenantId);
        }
        const ronda = async (previstos, modo = '--actividad') => {
            const antes = objetos.size;
            await ejecutarRespaldos(modo);
            const [primero, segundo, total] = eventos.splice(0);
            assert.deepEqual([primero.tenant, segundo.tenant], [a, b]);
            for (const evento of [primero, segundo]) {
                if (previstos.includes(evento.tenant)) {
                    assert.equal(evento.estado, 'ok');
                    assert.equal(objetos.get(evento.key).VersionId, evento.versionId);
                } else {
                    assert.equal(evento.estado, 'sin_cambios');
                    assert.equal(evento.corte, undefined);
                    assert.equal(evento.versionId, undefined);
                }
            }
            assert.equal(total.fallidos, 0);
            assert.equal(total.exitosos, previstos.length);
            assert.equal(total.omitidos, modo === '--actividad' ? 2 - previstos.length : undefined);
            assert.equal(objetos.size - antes, previstos.length);
        };
        const negocio = pools[a];
        const ultimo = async () => (await pools.control.query(
            'SELECT ultimo_backup_exitoso FROM control_tenants WHERE slug=$1', [a])).rows[0].ultimo_backup_exitoso;
        const cerrar = (slug, turno = 1) => ejecutarConContextoTenant(contextos[slug],
            () => cerrarCaja(turno, turno === 1 ? 110 : 100, 2, turno === 1 ? (slug === a ? 20 : 60) : 0));
        await ronda([a, b]);
        await ronda([]); // Ambos turnos siguen abiertos sin actividad.
        await cerrar(a);
        await ronda([a]); // El cierre de A se conserva aunque B siga abierto.
        const cierre = await ultimo();
        await pools[b].query('UPDATE productos SET precio=precio+1 WHERE id=1');
        await ronda([b]);
        await cerrar(b);
        await ronda([b]);
        // 22:15 a 10:45. Se comprueba la decisión en cada ronda, sin adelantar el reloj de PostgreSQL.
        for (let minutos = 15; minutos < 13 * 60; minutos += 15) await ronda([]);
        assert.deepEqual(await ultimo(), cierre);
        const estadoB = valor => pools.control.query('UPDATE control_tenants SET estado=$1 WHERE slug=$2', [valor, b]);
        await estadoB('suspendido');
        await ronda([b]); // Guardar la baja una sola vez.
        const marcaB = async () => (await pools.control.query(
            'SELECT estado, ultimo_backup_exitoso FROM control_tenants WHERE slug=$1', [b])).rows[0];
        const baja = await marcaB();
        assert.equal(baja.estado, 'suspendido');
        await ronda([]);
        await ronda([]);
        assert.deepEqual(await marcaB(), baja);
        await pools[b].query('UPDATE productos SET precio=precio+1 WHERE id=1');
        await ronda([b]);
        await ronda([]);
        assert.equal((await marcaB()).estado, 'suspendido');
        await estadoB('activo');
        await ronda([b]);
        await ronda([]);
        assert.deepEqual(await ultimo(), cierre);
        await negocio.query('UPDATE productos SET precio=precio+1 WHERE id=1');
        const codigo = process.exitCode;
        try {
            sinConfirmacion = true;
            await ejecutarRespaldos('--actividad');
            assert.equal(process.exitCode, 1);
            assert.equal(errores.length, 1);
            assert.equal(errores[0].tenant, a);
            assert.equal(eventos[0].estado, 'sin_cambios');
            assert.equal(eventos[1].fallidos, 1);
            assert.equal(eventos[1].exitosos, 0);
            assert.deepEqual(await ultimo(), cierre);
        } finally {
            sinConfirmacion = false;
            process.exitCode = codigo;
            eventos.length = 0;
        }
        await ronda([a]); // El precio cambió y la subida anterior no confirmó versión.
        await ronda([]);
        await pools.control.query('UPDATE control_tenants SET generacion_acceso=gen_random_uuid() WHERE slug=$1', [a]);
        await ronda([a]);
        await ronda([]);
        await negocio.query("INSERT INTO cajas_fisicas (nombre) VALUES ('Otra')");
        await negocio.query('INSERT INTO cajas (usuario_id,caja_fisica_id,monto_inicial) VALUES (2,2,100)');
        await ronda([a]);
        await ronda([]); // La primera caja continúa cerrada y la segunda sigue abierta.
        await cerrar(a, 2);
        await ronda([a]);
        await ronda([]);
        const metadata = [...objetos.values()].at(-1).Metadata;
        const actividad = crearSeguimiento({ tenant: await obtenerTenantPorSlug(a), directorio: estado,
            bucket: process.env.BACKUP_S3_BUCKET, region: process.env.AWS_REGION });
        const limite = Date.parse(metadata.corte) + 89 * 86_400_000;
        const alCorte = ms => actividad.sinCambios(negocio, { ...metadata, corte: new Date(ms).toISOString() });
        assert.equal(await alCorte(limite - 1), true);
        assert.equal(await alCorte(limite), false);
        await negocio.query("SELECT nextval(pg_get_serial_sequence('public.productos', 'id'))");
        await ronda([a]); // Incluso un cambio de secuencia sin filas nuevas invalida la marca.
        await ronda([]);
        const archivos = (await readdir(estado)).filter(nombre => nombre.startsWith('.actividad-'));
        assert.equal(archivos.length, 2);
        for (const archivo of archivos) await writeFile(join(estado, archivo), 'incompleto');
        await ronda([a, b]);
        await ronda([]);
        await ronda([a, b], '--all');
        await assert.rejects(instalarSenalEnPrueba(negocio, contextos[b].tenantId), /Destino/);
        await instalarSenalEnPrueba(negocio, (await obtenerTenantPorSlug(a)).tenant_id);
        const senal = () => leerSenal(negocio);
        const inicial = await senal();
        assert.equal(inicial.revisiones, null);
        assert.equal(inicial.disparadores.length, 62);
        await ronda([a, b]);
        const sesion = await negocio.connect();
        try {
            await sesion.query('BEGIN');
            await sesion.query('UPDATE productos SET precio=precio+1 WHERE id=1');
            assert.notDeepEqual(await leerSenal(sesion), inicial);
            await sesion.query('ROLLBACK');
        } finally {
            sesion.release();
        }
        assert.deepEqual(await senal(), inicial);
        await ronda([]);
        await negocio.query('UPDATE productos SET precio=precio WHERE id=1');
        await ronda([]); // Una escritura sin cambio material no crea otra copia.
        await negocio.query('UPDATE productos SET precio=precio+1 WHERE id=1');
        await ronda([a]);
        await ronda([]);
        await negocio.query('ALTER TABLE productos DISABLE TRIGGER d08_cambio');
        assert.equal(await senal(), null);
        await negocio.query('UPDATE productos SET precio=precio+1 WHERE id=1');
        await negocio.query('ALTER TABLE productos ENABLE ALWAYS TRIGGER d08_cambio');
        await ronda([a]);
        await ronda([]);
    });
});

for (const { actividad, piloto, invalido } of [
    { actividad: false }, { actividad: true },
    { piloto: 'piloto-1' }, { piloto: 'piloto-1', invalido: true }
]) test('D08 · observar control, dos restauraciones v30 y lecturas cruzadas en cada ronda' +
    (actividad ? ' con señal persistente' : '') + (piloto ? ' con padrón de cuatro' : '') +
    (invalido ? ' rechazando una reactivación' : ''), async t => {
    if (!process.env.POSTGRES_TEST_URL || !urlPruebas().searchParams.get('host')?.startsWith('/')) {
        return t.skip('Se requiere PostgreSQL desechable por socket privado.');
    }
    const anterior = process.env;
    const prolongado = !piloto && anterior.D08_ENSAYO_LARGO === '1';
    const dir = await mkdtemp(join(tmpdir(), 'ronda-'));
    t.after(async () => {
        process.env = anterior;
        await rm(dir, { recursive: true, force: true });
    });
    process.env = { PATH: anterior.PATH, NODE_ENV: 'test', POSTGRES_TEST_URL: anterior.POSTGRES_TEST_URL,
        RESTORE_DATABASE_URL: anterior.POSTGRES_TEST_URL, TMPDIR: dir, BACKUP_DIR: dir, PG_POOL_MAX: '1',
        BACKUP_S3_BUCKET: 'prueba-local', AWS_REGION: 'us-east-2', AWS_EC2_METADATA_DISABLED: 'true' };
    const directorio = join(dir, 'recepcion');
    await mkdir(directorio, { mode: 0o700 });
    const referencias = [];
    const inventarios = new Map();
    const objetos = almacenamientoLocal(t, (key, o) => {
        const base = key.split('/')[0];
        const origen = inventarios.get(base);
        referencias.push({ base, key, versionId: o.VersionId, corte: o.Metadata.corte,
            tablas: Number(origen.tablas), registros: origen.registros, inventario: origen.inventario,
            sha256: createHash('sha256').update(o.bytes).digest('hex') });
    });
    const eventos = [];
    t.mock.method(console, 'log', linea => eventos.push(JSON.parse(linea)));
    const b = piloto || 'tresaromas';
    if (piloto) process.env.RESTORE_PILOT_SLUG = piloto;
    await conBasesPostgres(['control', a, b, ...(piloto ? ['tresaromas'] : [])], async (pools, bases) => {
        process.env.CONTROL_DATABASE_URL = bases.control.url;
        process.env.TENANT_DATABASE_URLS_JSON = JSON.stringify({ [a]: bases[a].url, [b]: bases[b].url });
        await ejecutarMigracionesControl();
        await ejecutarMigracionesPlataforma({ planes: true, suscripciones: true, pruebas: true, soporte: true });
        if (piloto) {
            await negocioDeSedes(pools, bases, 'tresaromas');
            await pools.control.query("UPDATE control_tenants SET estado='suspendido' WHERE slug='tresaromas'");
        }
        await pools.control.query(`INSERT INTO control_tenants (tenant_id, nombre, slug, database_name, estado)
            VALUES (gen_random_uuid(), 'Archivo', 'archivo', 'sin_base', 'archivado')`);
        const originales = {};
        for (const slug of [a, b]) {
            const { tenantId } = await negocioDeSedes(pools, bases, slug, { otro: slug === b });
            if (actividad) await instalarSenalEnPrueba(pools[slug], tenantId);
            originales[slug] = await inventario(pools[slug], 30);
        }
        const inicial = await pools.control.query('SELECT oid FROM pg_database ORDER BY oid');
        let posicion = 0;
        const plan = { actividad, piloto, cluster: 'local', imagen: 'sha256:' + 'a'.repeat(64), negocios: [a, b],
            bucket: 'prueba-local', propietario: '000000000000',
            definiciones: { programa: 'control:1', operativas: 'copias:1', restaurar0: 'restore:1' } };
        // Solo se simulan el proveedor de tareas y los objetos. Los eventos
        // salen de los mismos ejecutores que leen, restauran y retiran cada copia.
        let padron;
        const vigilancia = crearVigilancia({
            plan, directorio, observadorActivo: () => true, // Señal simulada. La recepción se mide por separado.
            async obtenerTareas({ ronda }) {
                if (posicion === 1) return null;
                referencias.length = 0;
                // Lectura separada antes de cada copia, con las cajas de prueba en reposo.
                if (piloto) {
                    padron = (await pools.control.query('SELECT slug, estado, schema_version AS version FROM control_tenants')).rows;
                    if (invalido) padron.find(f => f.slug === 'tresaromas').estado = 'activo';
                }
                for (const base of ['control_plane', a, b]) {
                    const central = base === 'control_plane';
                    const db = central ? pools.control : pools[base];
                    const ref = await copiarAlCorte(db, central, async () => {});
                    const registros = central ? (await db.query('SELECT count(*)::int AS n FROM control_tenants')).rows[0].n : undefined;
                    inventarios.set(base, { ...ref, registros });
                }
                const tareas = [];
                async function tarea(etapa, ejecutar) {
                    const createdAt = new Date().toISOString();
                    await ejecutar();
                    tareas.push({ createdAt, stoppedAt: new Date().toISOString(), eventos: eventos.splice(0),
                        taskArn: randomUUID(), clusterArn: plan.cluster, taskDefinitionArn: plan.definiciones[etapa],
                        startedBy: ronda, lastStatus: 'STOPPED', stopCode: 'EssentialContainerExited',
                        containers: [{ name: 'App', lastStatus: 'STOPPED', exitCode: 0, imageDigest: plan.imagen }] });
                }
                await tarea('programa', async () => {
                    const o = await ejecutarControl(['backup', '--apply']);
                    await ejecutarControl(['restore', o.key, o.versionId, '--apply']);
                });
                await tarea('operativas', async () => {
                    if (!piloto) return ejecutarRespaldos('--all');
                    for (const slug of plan.negocios) await ejecutarRespaldos(slug);
                });
                await tarea('restaurar0', async () => {
                    for (const copia of tareas[1].eventos.filter(e => e.key)) {
                        await ensayarCopia({ ...copia, sonda: copia.tenant === a ? b : a, confirmado: true },
                            async cliente => assert.deepEqual(await inventario(cliente, 30), originales[copia.tenant]));
                    }
                });
                return tareas;
            },
            async leerReferencia({ ronda }) {
                // Referencia sintética en memoria. Ninguna garantía de supervivencia del equipo.
                return { ronda, bases: referencias, padron };
            },
            async abrirObjeto({ Key, VersionId }) {
                const o = objetos.get(Key);
                assert.equal(o.VersionId, VersionId);
                return { ...o, ContentLength: o.bytes.length, ServerSideEncryption: 'AES256', Body: Readable.from([o.bytes]) };
            }
        });
        if (invalido) {
            await assert.rejects(vigilancia.ronda(), /padrón independiente/);
            assert.equal(vigilancia.estado().vigente, false);
            assert.deepEqual(await readdir(directorio), []);
            return;
        }
        const entregas = [];
        const inicio = performance.now();
        for (; posicion < (prolongado ? 4 : 1); posicion++) {
            for (let s = vigilancia.estado(); s.esperaMs; s = vigilancia.estado()) {
                assert.ok(s.vigente);
                await esperar(Math.min(1000, s.esperaMs));
            }
            const ms = Math.round(performance.now() - inicio);
            assert.ok(Math.abs(ms - 90_000 * posicion) <= 5000);
            const resultado = await vigilancia.ronda();
            assert.ok(resultado.vigente);
            if (posicion === 1) {
                assert.equal(resultado.aceptada, false);
                assert.equal(resultado.cortes, 1);
                t.diagnostic('D08 · omisión explícita en ' + ms + ' ms');
                continue;
            }
            assert.ok(resultado.aceptada);
            assert.equal(resultado.acta.objetos.length, 3);
            assert.equal(resultado.acta.autoriza_operar, false);
            if (piloto) {
                const cierre = resultado.acta.tareas.programa.eventos.find(e => e.evento === 'restauracion_verificada');
                assert.equal(cierre.registros, 4);
                assert.doesNotMatch(JSON.stringify(resultado.acta), /tresaromas|archivo|suspendido/);
            }
            const lecturas = resultado.acta.tareas.restaurar0.eventos.filter(e => e.fase === 'durante');
            assert.equal(new Set(lecturas.map(e => e.tenant)).size, 2);
            assert.deepEqual((await pools.control.query('SELECT oid FROM pg_database ORDER BY oid')).rows, inicial.rows);
            assert.deepEqual(await readdir(dir), ['recepcion']);
            entregas.push('ronda-00' + resultado.cortes);
            assert.deepEqual((await readdir(directorio)).sort(), entregas);
            t.diagnostic('D08 · inicio ' + ms + ' ms · tablas ' + resultado.acta.objetos.map(o => o.tablas).join('/') +
                ' · lecturas solapadas ' + lecturas.length + ' · edad al publicar ' + resultado.edadMs + ' ms' +
                ' · máxima ' + resultado.maximoMs + ' ms');
        }
        assert.equal(vigilancia.estado().cortes, prolongado ? 3 : 1);
        vigilancia.cerrar();
    });
});

test('control independiente · compara cada fila del corte y retira solo su temporal aun ante fallos', async t => {
    if (!process.env.POSTGRES_TEST_URL || !urlPruebas().searchParams.get('host')?.startsWith('/')) {
        return t.skip('Se requiere PostgreSQL desechable por socket privado.');
    }
    const anterior = process.env;
    const dir = await mkdtemp(join(tmpdir(), 'control-copias-'));
    t.after(async () => {
        process.env = anterior;
        await rm(dir, { recursive: true, force: true });
    });
    process.env = { PATH: anterior.PATH, NODE_ENV: 'test', POSTGRES_TEST_URL: anterior.POSTGRES_TEST_URL,
        RESTORE_DATABASE_URL: anterior.POSTGRES_TEST_URL, TMPDIR: dir, BACKUP_S3_BUCKET: 'prueba-control',
        AWS_REGION: 'us-east-2', AWS_EC2_METADATA_DISABLED: 'true' };
    const objetos = almacenamientoLocal(t);
    const eventos = [];
    t.mock.method(console, 'log', linea => eventos.push(JSON.parse(linea)));
    await conBasesPostgres(['control', 'operativa'], async ({ control }, plan) => {
        process.env.CONTROL_DATABASE_URL = plan.control.url;
        await ejecutarMigracionesControl();
        await control.query(`INSERT INTO control_tenants (tenant_id,nombre,slug,database_name,estado,schema_version)
            VALUES (gen_random_uuid(),'Sintético','cafeteria',$1,'activo',29),
                   (gen_random_uuid(),'Suspendido','otro','otro','suspendido',29)`, [plan.operativa.base]);
        const bases = async () => (await control.query('SELECT oid,datname FROM pg_database ORDER BY oid')).rows;
        const antes = await bases();
        await assert.rejects(ejecutarControl(['backup']), /Uso/);
        await assert.rejects(ejecutarControl(['restore', 'cafeteria/caja-backup-x.dump', 'a', '--apply']), /Uso/);
        for (const extendido of [false, true]) {
            if (extendido) await ejecutarMigracionesPlataforma();
            if (extendido) await control.query(`
                INSERT INTO control_tenants (tenant_id,nombre,slug,database_name,estado)
                SELECT gen_random_uuid(),'Ensayo','retirado-'||i,'archivo_'||i,'archivado'
                FROM generate_series(1,1024) AS i
            `);
            const { key, versionId } = await ejecutarControl(['backup', '--apply']);
            const objeto = objetos.get(key);
            assert.match(key, /^control_plane\/control-/);
            assert.equal(objeto.Metadata.version, 'control');
            const args = ['restore', key, versionId, '--apply'];
            await control.query("UPDATE control_tenants SET nombre=nombre || 'X' WHERE slug='cafeteria'");
            const resultado = await ejecutarControl(args);
            assert.equal(resultado.coincide, true);
            assert.equal(resultado.tablas, extendido ? 8 : 1);
            assert.equal(resultado.registros, extendido ? 1026 : 2);
            assert.deepEqual(await bases(), antes);
            objeto.Metadata.inventario = '0'.repeat(64);
            await assert.rejects(ejecutarControl(args), /inventario/);
            assert.deepEqual(await bases(), antes);
        }
        assert.equal(eventos.filter(e => e.evento === 'temporal_eliminada').length, 4);
        assert.deepEqual(await readdir(dir), []);
        assert.equal((await control.query("SELECT nombre FROM control_tenants WHERE slug='cafeteria'")).rows[0].nombre,
            'SintéticoXX');
    });
});

test('migración v29 a v30 · conserva el corte anterior, el posterior y la coincidencia con el control', async t => {
    if (!process.env.POSTGRES_TEST_URL || !urlPruebas().searchParams.get('host')?.startsWith('/')) {
        return t.skip('Se requiere PostgreSQL desechable por socket privado.');
    }
    const anterior = process.env;
    const dir = await mkdtemp(join(tmpdir(), 'pos-migracion-'));
    t.after(async () => {
        process.env = anterior;
        await rm(dir, { recursive: true, force: true });
    });
    process.env = { PATH: anterior.PATH, NODE_ENV: 'test', POSTGRES_TEST_URL: anterior.POSTGRES_TEST_URL,
        RESTORE_DATABASE_URL: anterior.POSTGRES_TEST_URL, BACKUP_DIR: dir, TMPDIR: dir,
        BACKUP_S3_BUCKET: 'prueba-local', AWS_REGION: 'us-east-2', AWS_EC2_METADATA_DISABLED: 'true' };
    const objetos = almacenamientoLocal(t);
    const eventos = [];
    t.mock.method(console, 'log', linea => eventos.push(JSON.parse(linea)));
    const negocios = [a, 'tresaromas'];
    await conBasesPostgres(['control', ...negocios], async (pools, plan) => {
        process.env.CONTROL_DATABASE_URL = plan.control.url;
        process.env.TENANT_DATABASE_URLS_JSON = JSON.stringify(Object.fromEntries(negocios.map(s => [s, plan[s].url])));
        await ejecutarMigracionesControl();
        const antes = {};
        for (const slug of negocios) {
            await prepararNegocio(pools, plan, slug, 29);
            antes[slug] = await inventario(pools[slug], 29);
        }
        const bases = async () => (await pools.control.query('SELECT oid,datname FROM pg_database ORDER BY oid')).rows;
        const iniciales = await bases();
        async function ensayar(version) {
            await ejecutarRespaldos('--all');
            const copias = eventos.filter(e => e.key && e.tenant && e.esquema === 'v' + version);
            assert.equal(copias.length, 2);
            const { key, versionId } = await ejecutarControl(['backup', '--apply']);
            const control = await ejecutarControl(['restore', key, versionId, '--apply']);
            assert.equal(control.registros, 2);
            for (const copia of copias) {
                const sonda = negocios.find(s => s !== copia.tenant);
                const resultado = await ensayarCopia({ ...copia, sonda, confirmado: true });
                assert.equal(resultado.coincide, true);
                assert.equal(resultado.migraciones, version);
                assert.deepEqual(await bases(), iniciales);
            }
            return copias;
        }
        const previas = await ensayar(29);
        for (const slug of negocios) {
            await actualizar(pools[slug], antes[slug].historial);
            const despues = await inventario(pools[slug], 30);
            await actualizar(pools[slug], despues.historial);
            assert.deepEqual(despues.productos, antes[slug].productos.map(p => ({ ...p, codigo_barras: null })));
            assert.deepEqual(despues, { ...antes[slug], productos: despues.productos, historial: despues.historial });
            const cambio = await pools.control.query(`UPDATE control_tenants SET schema_version=30
                WHERE slug=$1 AND schema_version=29 AND ultimo_backup_exitoso IS NOT NULL`, [slug]);
            assert.equal(cambio.rowCount, 1);
        }
        await ensayar(30);
        assert.equal(objetos.size, 6);
        const solicitud = { ...previas[0], sonda: negocios.find(s => s !== previas[0].tenant), confirmado: true };
        await assert.rejects(ensayarCopia({ ...solicitud, esquema: 'v30' }), /corte/);
        assert.equal((await ensayarCopia(solicitud)).migraciones, 29);
        assert.deepEqual(await bases(), iniciales);
        assert.deepEqual(await readdir(dir), []);
    });
});

for (const [version, segundo] of [[29, 'tresaromas'], [30, 'tresaromas'], [30, 'verificacion-rds'], [30, 'piloto-1']]) {
    test(`BKP-001 · v${version} restaura en ambos sentidos entre ${a} y ${segundo} sin interrumpir al otro negocio`,
        t => probarRecuperacion(t, version, segundo));
}

async function probarRecuperacion(t, version, b) {
    const esquema = `v${version}`;
    const sondaPara = slug => b === 'verificacion-rds' ? undefined : (slug === a ? b : a);
    if (!process.env.POSTGRES_TEST_URL || !urlPruebas().searchParams.get('host')?.startsWith('/')) {
        return t.skip('Se requiere PostgreSQL desechable por socket privado.');
    }
    const anterior = process.env;
    const codigo = process.exitCode;
    const directorio = await mkdtemp(join(tmpdir(), 'pos-restore-'));
    t.after(async () => {
        process.env = anterior;
        process.exitCode = codigo;
        await rm(directorio, { recursive: true, force: true });
    });
    process.env = {
        ...(b === 'piloto-1' && { RESTORE_PILOT_SLUG: b }),
        PATH: anterior.PATH, NODE_ENV: 'test', POSTGRES_TEST_URL: anterior.POSTGRES_TEST_URL,
        RESTORE_DATABASE_URL: anterior.POSTGRES_TEST_URL, BACKUP_DIR: directorio, TMPDIR: directorio,
        BACKUP_S3_BUCKET: 'prueba-local', AWS_REGION: 'us-east-2', AWS_EC2_METADATA_DISABLED: 'true'
    };
    const objetos = almacenamientoLocal(t);
    const eventos = [];
    t.mock.method(console, 'log', linea => eventos.push(JSON.parse(linea)));
    await conBasesPostgres(['control', a, b], async (pools, plan) => {
        const { control } = pools;
        process.env.CONTROL_DATABASE_URL = plan.control.url;
        process.env.TENANT_DATABASE_URLS_JSON = JSON.stringify({ [a]: plan[a].url, [b]: plan[b].url });
        await ejecutarMigracionesControl();
        const cortes = {};
        for (const slug of [a, b]) {
            await prepararNegocio(pools, plan, slug, version);
            cortes[slug] = await inventario(pools[slug], version);
            const corte = cortes[slug];
            if (version === 30) assert.deepEqual(corte.productos.map(p => p.codigo_barras), ['000123', slug, slug.toUpperCase(), null]);
            else assert.equal('codigo_barras' in corte.productos[0], false);
            assert.deepEqual(corte.cajas_fisicas.map(c => c.activa), [1, 0]);
            assert.deepEqual(corte.movimientos_pagos.map(p => [p.metodo_pago, p.monto]),
                [['efectivo', '10'], ['qr', slug === a ? '20' : '60']]);
        }
        assert.deepEqual(cortes[a].solicitudes_fiscales.map(s => [s.proveedor, s.estado]),
            version === 30 ? [['historico', 'emitida']] : []);
        assert.deepEqual(cortes[b].solicitudes_fiscales, []);
        assert.notEqual(cortes[a].usuarios[0].tenant_id, cortes[b].usuarios[0].tenant_id);
        assert.equal(cortes[a].movimientos[0].id, cortes[b].movimientos[0].id);
        assert.deepEqual([cortes[a].movimientos[0].monto, cortes[b].movimientos[0].monto], ['30', '70']);
        assert.deepEqual([cortes[a].insumos[0].stock_actual, cortes[b].insumos[0].stock_actual], [8, 40]);
        const corteUtc = new Date().toISOString();
        await ejecutarRespaldos('--all');
        const copias = eventos.filter(e => e.estado === 'ok' && e.key);
        assert.equal(copias.length, 2);
        const registro = async () => (await control.query('SELECT * FROM control_tenants ORDER BY slug')).rows;
        const bases = async () => (await control.query('SELECT datname, oid FROM pg_database ORDER BY oid')).rows;
        const esperado = await registro();
        const iniciales = await bases();
        if (b === 'piloto-1') {
            const estacion = await pools[b].query('UPDATE cajas_fisicas SET activa=0 WHERE activa=1 RETURNING id');
            assert.equal(estacion.rowCount, 1);
            for (const { key, versionId, tenant } of copias) {
                eventos.length = 0;
                await assert.rejects(ensayarCopia({ key, versionId, esquema, sonda: sondaPara(tenant),
                    confirmado: true }), /estación activa/);
                assert.deepEqual(eventos, []);
                assert.deepEqual(await bases(), iniciales);
            }
            await pools[b].query('UPDATE cajas_fisicas SET activa=1 WHERE id=$1', [estacion.rows[0].id]);
        }
        async function comprobarConservacion() {
            assert.deepEqual(await registro(), esperado);
            assert.deepEqual(await bases(), iniciales);
            for (const slug of [a, b]) assert.deepEqual(await inventario(pools[slug], version), cortes[slug]);
            assert.deepEqual(await readdir(directorio), []);
            assert.equal(process.exitCode, codigo);
        }
        for (const { key, versionId, tenant } of copias) {
            eventos.length = 0;
            const inicio = Date.now();
            let comparada = false;
            const solicitud = { key, versionId, esquema, sonda: sondaPara(tenant), confirmado: true };
            await ensayarCopia(solicitud, async (cliente, copia) => {
                const { nombre, oid } = copia;
                assert.match(nombre, /^restore_[a-z0-9_]{1,22}_[0-9a-f]{32}$/);
                assert.ok(nombre.startsWith('restore_' + tenant.slice(0, 22).replace(/-/g, '_') + '_'));
                assert.equal((await cliente.query('SELECT current_database() AS base')).rows[0].base, nombre);
                assert.equal((await cliente.query('SHOW transaction_read_only')).rows[0].transaction_read_only, 'on');
                assert.deepEqual((await bases()).filter(x => x.datname === nombre), [{ datname: nombre, oid }]);
                assert.deepEqual(await registro(), esperado);
                assert.ok(!esperado.some(x => x.database_name === nombre));
                assert.deepEqual(await inventario(cliente, version), cortes[tenant]);
                await assert.rejects(validarRestauracion(cliente, { ...copia, oid: 0 }), new RegExp(esquema));
                const otroEsquema = version === 29 ? 'v30' : 'v29';
                await assert.rejects(validarRestauracion(cliente, { ...copia, esquema: otroEsquema }), new RegExp(otroEsquema));
                await assert.rejects(validarRestauracion(cliente, { ...copia, nombre: plan[tenant].base }), /datos del negocio/);
                await assert.rejects(validarRestauracion(cliente, { ...copia, esquema: 'v10' }), /v10/);
                await assert.rejects(validarRestauracion(cliente, { ...copia, esquema: 'v9' }), /v9/);
                comparada = true;
            });
            assert.ok(comparada);
            assert.equal(eventos.at(-1).evento, 'restauracion_verificada');
            const lecturas = eventos.filter(e => e.evento === 'lectura_segundo_tenant');
            assert.deepEqual([...new Set(lecturas.map(e => e.fase))], ['antes', 'durante', 'despues', 'despues_de_eliminar']);
            assert.ok(lecturas.every(e => e.estado === 'ok' && e.tenant === (tenant === a ? b : a)));
            const solapadas = eventos.find(e => e.evento === 'lecturas_solapadas').cantidad;
            assert.ok(solapadas > 0);
            const instante = evento => Date.parse(eventos.find(e => e.evento === evento).utc);
            const duracion = instante('pg_restore_fin') - instante('pg_restore_inicio');
            const final = eventos.at(-1);
            assert.match(key, /-s1-\d{8}T/);
            assert.equal(objetos.get(key).Metadata.version, esquema);
            assert.equal(final.corte, objetos.get(key).Metadata.corte);
            assert.equal(final.coincide, true);
            assert.ok(final.tablas > 13);
            const eventoValidacion = `esquema_${esquema}_verificado`;
            const validacion = eventos.find(e => e.evento === eventoValidacion);
            assert.equal(validacion.movimientos_sin_desglose, '0');
            assert.equal(validacion.pagos_validos, true);
            t.diagnostic(`${tenant} · corte ${corteUtc} · ${objetos.get(key).bytes.length} bytes · ${final.destino} OID ${final.oid}`
                + ` · ciclo ${Date.now() - inicio} ms · hasta validar SHA ${instante('dump_verificado') - inicio} ms`
                + ` · pg_restore ${duracion} ms · hasta verificación ${instante(eventoValidacion) - instante('pg_restore_fin')} ms`
                + ` · cotejo y retirada ${instante('temporal_eliminada') - instante(eventoValidacion)} ms`
                + ` · lecturas solapadas ${solapadas}`);
            await comprobarConservacion();
        }

        const { key, versionId } = copias.find(c => c.tenant === a);
        const original = objetos.get(key);
        const otra = objetos.get(copias.find(c => c.tenant === b).key);
        async function rechazar(cambios, error, creada, cotejos = 0) {
            eventos.length = 0;
            objetos.set(key, { ...original, ...cambios });
            const cotejar = t.mock.fn();
            await assert.rejects(ensayarCopia({ key, versionId, esquema, sonda: sondaPara(a), confirmado: true }, cotejar), error);
            objetos.set(key, original);
            assert.equal(cotejar.mock.callCount(), cotejos);
            assert.equal(eventos.some(e => e.evento === 'restauracion_verificada'), false);
            assert.equal(eventos.some(e => e.evento === 'creacion_temporal_inicio'), creada);
            assert.equal(eventos.some(e => e.evento === 'pg_restore_inicio'), creada);
            assert.equal(eventos.some(e => e.evento === 'temporal_eliminada'), creada);
            await comprobarConservacion();
        }
        await rechazar({ bytes: original.bytes.subarray(1) }, /SHA-256/, false);
        await rechazar({ versionDevuelta: 'otra' }, /versión descargada/, false);
        await rechazar({ ChecksumSHA256: undefined }, /SHA-256/, false);
        await rechazar({ Metadata: undefined }, /corte/, false);
        await rechazar({ Metadata: { ...original.Metadata, version: 'v10' } }, /corte/, false);
        await rechazar({ Metadata: { ...original.Metadata, inventario: '0'.repeat(64) } }, /inventario/, true);
        // El checksum es válido, pero no lo son el formato o la identidad del negocio.
        const bytes = Buffer.from('archivo inválido');
        await rechazar({ bytes, ChecksumSHA256: createHash('sha256').update(bytes).digest('base64') }, /pg_restore falló/, true);
        await rechazar({ bytes: otra.bytes, ChecksumSHA256: otra.ChecksumSHA256 }, /datos del negocio/, true);
        // Simular una sola lectura fallida de B en cada fase sin dejar B fuera de servicio.
        for (const [inicioFase, fase, error] of [
            ['pg_restore_inicio', 'durante', /continuidad/],
            ['pg_restore_fin', 'despues', /lectura final/],
            ['temporal_eliminada', 'despues_de_eliminar', /lectura final/]
        ]) {
            let pendiente = true;
            const consultar = Pool.prototype.query;
            const sonda = t.mock.method(Pool.prototype, 'query', function (...args) {
                if (pendiente && this.options.connectionString === plan[b].url && eventos.some(e => e.evento === inicioFase)) {
                    pendiente = false;
                    return Promise.reject(new Error('Lectura interrumpida'));
                }
                return consultar.apply(this, args);
            });
            try {
                await rechazar({}, error, true, fase === 'durante' ? 0 : 1);
                assert.deepEqual(eventos.filter(e => e.estado === 'error').map(e => e.fase), [fase]);
            } finally {
                sonda.mock.restore();
            }
        }
        // Una sonda cruzada debe detener la recuperación antes de crear el destino.
        process.env.TENANT_DATABASE_URLS_JSON = JSON.stringify({ [a]: plan[a].url, [b]: plan[a].url });
        await rechazar({}, b === 'piloto-1' ? /identidad y estación activa/ : /lectura inicial/, false);
    });
}

for (const [version, error] of [[29, /estructura incompatible con v29/], [30, /barras/]]) {
    test(`anotar v${version} sin aplicar su migración no acredita la estructura`, async t => {
        if (!process.env.POSTGRES_TEST_URL) return t.skip('Se requiere PostgreSQL de pruebas.');
        await conBasesPostgres(['incompleta'], async ({ incompleta }) => {
            await prepararVersion(incompleta, version - 1);
            await abrirCaja(incompleta);
            await incompleta.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version]);
            const { rows: [datos] } = await incompleta.query(`
                SELECT datname AS nombre, oid, (SELECT tenant_id FROM usuarios) AS tenant_id
                FROM pg_database WHERE datname = current_database()
            `);
            await assert.rejects(validarRestauracion(incompleta, {
                nombre: datos.nombre, oid: datos.oid, origen: { tenant_id: datos.tenant_id }, esquema: `v${version}`
            }), error);
        });
    });
}

test('v30 rechaza historiales y datos incoherentes aunque coincidan los conteos', async t => {
    if (!process.env.POSTGRES_TEST_URL) return t.skip('Se requiere PostgreSQL de pruebas.');
    const eventos = [];
    t.mock.method(console, 'log', linea => eventos.push(JSON.parse(linea)));
    await conBasesPostgres(['control', 'muestra'], async (pools, plan) => {
        process.env.CONTROL_DATABASE_URL = plan.control.url;
        await ejecutarMigracionesControl();
        const acta = await negocioDeSedes(pools, plan, 'muestra');
        const db = pools.muestra;
        const { rows: [identidad] } = await db.query('SELECT datname AS nombre, oid FROM pg_database WHERE datname = current_database()');
        const copia = { ...identidad, esquema: 'v30', origen: { tenant_id: acta.tenantId } };
        const cliente = await db.connect();
        try {
            // Una base v30 con el último asiento oculto no es una copia v29.
            await cliente.query('BEGIN');
            try {
                await cliente.query('DELETE FROM schema_migrations WHERE version = 30');
                await assert.rejects(validarRestauracion(cliente, { ...copia, esquema: 'v29' }), /productos incompatible con v29/);
            } finally {
                await cliente.query('ROLLBACK');
            }
            // El histórico sin desglose se conserva. Si hay pagos, deben cuadrar al centavo.
            await cliente.query('BEGIN');
            try {
                const { rows: [venta] } = await cliente.query(`INSERT INTO movimientos
                    (caja_id, usuario_id, tipo, monto, metodo_pago, monto_efectivo)
                    VALUES (1, 2, 'ingreso', 17.25, 'efectivo', 17.25) RETURNING id`);
                await validarRestauracion(cliente, copia);
                assert.equal(eventos.at(-1).movimientos_sin_desglose, '1');
                await cliente.query(`INSERT INTO movimientos_pagos (movimiento_id, metodo_pago, monto)
                    VALUES ($1, 'efectivo', 17.24)`, [venta.id]);
                await assert.rejects(validarRestauracion(cliente, copia), /pagos/);
            } finally {
                await cliente.query('ROLLBACK');
            }
            // Cada incoherencia se prepara en una transacción aparte sobre el fixture aislado.
            for (const [cambio, error] of [
                ['UPDATE schema_migrations SET version = 31 WHERE version = 29', /historial/],
                ['INSERT INTO schema_migrations (version) VALUES (31)', /historial/],
                ['UPDATE cajas_fisicas SET activa = 0 WHERE id = 1', /estructura/],
                [`INSERT INTO usuarios (tenant_id, nombre, nombre_usuario, rol, pin_o_password)
                    SELECT CASE WHEN n = 11 THEN gen_random_uuid() ELSE u.tenant_id END,
                        'Operador ' || n, 'usuario' || n, 'user', ''
                    FROM usuarios u CROSS JOIN generate_series(1,11) n WHERE u.id = 1 ORDER BY n`, /datos del negocio/],
                [`INSERT INTO avisos (tenant_id, origen, incidencia, prioridad, insumo_id)
                    VALUES (gen_random_uuid(), 'stock', 'prueba', 'alta', 1)`, /otro negocio/],
                ['UPDATE insumos SET stock_actual = 9 WHERE id = 1', /saldos/]
            ]) {
                await cliente.query('BEGIN');
                try {
                    await cliente.query(cambio);
                    await assert.rejects(validarRestauracion(cliente, copia), error);
                } finally {
                    await cliente.query('ROLLBACK');
                }
            }
        } finally {
            cliente.release();
        }
        await validarRestauracion(db, copia);
        await instalarSucursalesEnPool(db, acta);
        await validarRestauracion(db, copia);
        await instalarSucursalesEnPool(db, acta, { operacion: true });
        await validarRestauracion(db, copia);
    });
});
