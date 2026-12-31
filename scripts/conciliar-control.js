// Mantenimiento sin tráfico. La única escritura permitida es en la copia del control.
'use strict';

const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { obtenerPool, cerrarPoolsPostgres } = require('../database/postgres');
const { validarSlugAlta } = require('../server/tenancy/tenant-registry');

class ErrorConciliacion extends Error {}

function exigir(condicion, mensaje) {
    if (!condicion) throw new ErrorConciliacion(mensaje);
}

function huella(valor) {
    return createHash('sha256').update(JSON.stringify(valor)).digest('hex');
}

function preparar(args) {
    const [destino, modo = '--comprobar', aprobacion] = args;
    exigir(process.env.PANEL_HABILITADO === 'false', 'El panel debe estar cerrado.');
    exigir(args.length === (modo === '--comprobar' ? 2 : 3) &&
        ['--comprobar', '--apply', '--revertir'].includes(modo) &&
        (modo === '--comprobar' || /^[a-f0-9]{64}$/.test(aprobacion)),
    'Uso: destino --comprobar | destino --apply huella | destino --revertir huella');
    const url = new URL(process.env.CONTROL_DATABASE_URL);
    const origen = url.pathname.slice(1);
    const parametros = ['host', 'port', 'user', 'sslmode', 'ssl', 'sslrootcert', 'sslcert', 'sslkey', 'application_name'];
    const hosts = url.searchParams.getAll('host');
    exigir(['postgres:', 'postgresql:'].includes(url.protocol) && !url.hash &&
        [...url.searchParams.keys()].every(k => parametros.includes(k) && url.searchParams.getAll(k).length === 1) &&
        (url.hostname ? !hosts.length : hosts[0]?.startsWith('/')), 'Conexión de control ambigua.');
    const laboratorio = process.env.NODE_ENV === 'test' && process.env.POSTGRES_TEST_URL &&
        !url.hostname && /^pos_f3_[a-f0-9]{20}_0$/.test(origen);
    if (laboratorio) {
        const base = new URL(process.env.POSTGRES_TEST_URL);
        exigir(base.pathname === '/postgres', 'Mantenimiento de prueba inválido.');
        base.pathname = '/' + origen;
        exigir(base.href === url.href && destino === origen.slice(0, -1) + '1', 'Copia de prueba inesperada.');
    } else {
        exigir(origen === 'control_plane' && /^copia_control_[a-f0-9]{32}$/.test(destino),
            'Se requiere un control original y una copia de mantenimiento independiente.');
    }
    return { url, origen, destino, modo, aprobacion };
}

async function abrir(clientes, url, nombre) {
    const direccion = new URL(url);
    direccion.pathname = '/' + nombre;
    const cliente = await obtenerPool(direccion.href).connect();
    clientes.push(cliente);
    await cliente.query('BEGIN');
    await cliente.query("SET LOCAL search_path = pg_catalog");
    await cliente.query("SET LOCAL lock_timeout = '3s'");
    await cliente.query("SET LOCAL statement_timeout = '30s'");
    await cliente.query("SET LOCAL idle_in_transaction_session_timeout = '120s'");
    await cliente.query("SET LOCAL TIME ZONE 'UTC'");
    await cliente.query('SET LOCAL row_security = off');
    const { rows: [base] } = await cliente.query(
        'SELECT oid FROM pg_database WHERE datname = current_database() AND datname = $1', [nombre]);
    exigir(base, 'La base conectada no coincide con el nombre previsto.');
    return { cliente, oid: base.oid };
}

// El orden fijo y NOWAIT evitan esperar a otra conciliación o competir con escritores.
async function control({ cliente, oid }, copia) {
    const { rows: tablas } = await cliente.query(`
        SELECT c.relname AS nombre, c.oid, c.relkind, n.nspname AS esquema
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r','p','f','m') AND n.nspname NOT IN ('pg_catalog','information_schema')
          AND n.nspname !~ '^pg_'
        ORDER BY c.relname COLLATE "C"`);
    const registro = tablas.find(t => t.nombre === 'control_tenants');
    exigir(registro && tablas.every(t => t.esquema === 'public' && t.relkind === 'r' &&
        /^[a-z_][a-z0-9_]*$/.test(t.nombre)) && !tablas.some(t => ['usuarios', 'schema_migrations'].includes(t.nombre)),
    'El destino no es un control independiente.');
    for (const { nombre } of tablas) {
        const modo = copia && nombre === 'control_tenants' ? 'SHARE ROW EXCLUSIVE' : 'SHARE';
        await cliente.query(`LOCK TABLE ONLY public."${nombre}" IN ${modo} MODE NOWAIT`);
    }
    const { rows: [estructura] } = await cliente.query(`
        SELECT 'public.control_tenants'::regclass::oid = $1 AS estable,
          EXISTS (SELECT FROM pg_rewrite WHERE ev_class = $1) AS personalizada`, [registro.oid]);
    exigir(estructura.estable && !estructura.personalizada, 'Registro sustituido o con reglas de escritura inesperadas.');
    const { rows: reglas } = await cliente.query(`
        SELECT tgname, tgenabled, tgfoid = to_regprocedure('public.comprobar_activacion_alta()') AS conocida,
            pg_get_triggerdef(oid) AS definicion, pg_get_functiondef(tgfoid) AS funcion
        FROM pg_trigger WHERE tgrelid = $1 AND NOT tgisinternal AND (tgtype & 16) <> 0`, [registro.oid]);
    exigir(reglas.length === Number(tablas.some(t => t.nombre === 'plataforma_altas')) &&
        reglas.every(r => r.tgname === 'altas_activacion' && r.tgenabled === 'O' && r.conocida),
    'Reglas de activación del registro inesperadas.');
    if (tablas.some(t => t.nombre === 'plataforma_identidad')) {
        const { rows: [r] } = await cliente.query(`
            SELECT EXISTS (SELECT FROM public.plataforma_sesiones WHERE revocada_en IS NULL)
                OR EXISTS (SELECT FROM public.plataforma_retos WHERE consumido_en IS NULL AND expira_en > now()) AS abiertos`);
        exigir(!r.abiertos, 'Hay sesiones o desafíos centrales pendientes. Conciliar antes de continuar.');
    }
    const { rows: negocios } = await cliente.query(`
        SELECT tenant_id, slug, estado, database_name, schema_version, base_oid, generacion_acceso, registro_oid
        FROM public.control_tenants ORDER BY tenant_id`);
    exigir(negocios.length > 0, 'No hay asociaciones que conciliar.');
    return { cliente, oid, registro: registro.oid, tablas, negocios, reglas };
}

// Solo se normaliza registro_oid. Estados, generaciones, permisos, revocaciones,
// historial y demás datos deben coincidir incluso cuando el recuento sea igual.
async function contenido(c) {
    const inventario = [];
    for (const { nombre } of c.tablas) {
        const fila = nombre === 'control_tenants' ? "to_jsonb(t) - 'registro_oid'" : 'to_jsonb(t)';
        const { rows: [dato] } = await c.cliente.query(`
            SELECT count(*) AS total, sha256(string_agg(h, ''::bytea ORDER BY h)) AS suma
            FROM (SELECT sha256(convert_to((${fila})::text, 'UTF8')) AS h FROM ONLY public."${nombre}" t) f`);
        inventario.push([nombre, dato.total, dato.suma?.toString('hex')]);
    }
    return huella([inventario, c.reglas]);
}

// Algunas tablas de dispositivo no dependen de usuarios por clave externa.
// También hay que descartar filas ajenas en ellas y en las ampliaciones.
async function comprobarPertenencia(cliente, id) {
    const { rows: tablas } = await cliente.query(`
        SELECT n.nspname AS esquema, c.relname AS nombre, c.relkind, c.oid
        FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE a.attname = 'tenant_id' AND NOT a.attisdropped
          AND c.relkind IN ('r','p','f','m') AND n.nspname NOT IN ('pg_catalog','information_schema')
          AND n.nspname !~ '^pg_'
        ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C"`);
    exigir(tablas.some(t => t.esquema === 'public' && t.nombre === 'usuarios') &&
        tablas.every(t => t.relkind === 'r' && [t.esquema, t.nombre].every(n => /^[a-z_][a-z0-9_]*$/.test(n))),
    'Estructura operativa sin verificar.');
    const nombres = tablas.map(t => `"${t.esquema}"."${t.nombre}"`);
    await cliente.query(`LOCK TABLE ${nombres.join(', ')} IN SHARE MODE NOWAIT`);
    const consultas = nombres.map(n => `SELECT 1 FROM ONLY ${n} WHERE tenant_id IS DISTINCT FROM $1`);
    const { rowCount } = await cliente.query(consultas.join(' UNION ALL ') + ' LIMIT 1', [id]);
    exigir(rowCount === 0, 'Una tabla operativa contiene datos de otro negocio.');
    return tablas;
}

async function operativas(clientes, plan, fuente) {
    const referencias = [];
    const nombres = new Set([plan.origen, plan.destino, 'postgres', 'template0', 'template1']);
    const slugs = new Set();
    for (const negocio of fuente.negocios) {
        const { database_name: nombre, tenant_id: id, slug, base_oid: oid, estado, schema_version: version } = negocio;
        exigir(/^[a-z_][a-z0-9_]{0,62}$/.test(nombre) && !nombres.has(nombre) && !slugs.has(slug) &&
            validarSlugAlta(slug, 'admicash.com') === slug && negocio.generacion_acceso,
        'Nombre, generación o asociación duplicada o inválida.');
        nombres.add(nombre);
        slugs.add(slug);
        const { rows: [base] } = await fuente.cliente.query('SELECT oid FROM pg_database WHERE datname = $1', [nombre]);
        if (estado === 'archivado' && !base) continue;
        exigir(['activo', 'suspendido', 'archivado'].includes(estado) && version > 0 && base && base.oid === oid,
            'El registro contiene una base ausente, sustituida o en incorporación.');
        const op = await abrir(clientes, plan.url, nombre);
        exigir(op.oid === oid, 'La identidad física de una operativa cambió.');
        await op.cliente.query('LOCK TABLE public.schema_migrations IN SHARE MODE NOWAIT');
        const tablas = await comprobarPertenencia(op.cliente, id);
        const { rows: [r] } = await op.cliente.query(`
            SELECT to_regclass('public.control_tenants') IS NULL AS operativa,
                (SELECT array_agg(version ORDER BY version) FROM public.schema_migrations) AS historial,
                EXISTS (SELECT FROM ONLY public.usuarios WHERE tenant_id = $1) AS propios`, [id]);
        exigir(r.operativa && r.propios && r.historial?.length === version &&
            r.historial.every((v, i) => v === i + 1), 'El negocio o su historial no coinciden con el control.');
        referencias.push([id, oid, tablas, version]);
    }
    return referencias;
}

async function conciliarControl(args) {
    const plan = preparar(args);
    const clientes = [];
    try {
        const fuente = await control(await abrir(clientes, plan.url, plan.origen), false);
        const copia = await control(await abrir(clientes, plan.url, plan.destino), true);
        exigir(fuente.oid !== copia.oid && fuente.registro !== copia.registro &&
            fuente.negocios.every(n => n.registro_oid === fuente.registro), 'No se pudo fijar un origen independiente y vigente.');
        exigir(isDeepStrictEqual(fuente.reglas, copia.reglas), 'La protección de altas difiere del origen.');
        const vinculada = copia.negocios.every(n => n.registro_oid === copia.registro);
        exigir(vinculada || copia.negocios.every(n => n.registro_oid === fuente.registro),
            'La copia contiene vínculos de distintos registros.');
        const resumen = await contenido(fuente);
        exigir(resumen === await contenido(copia), 'La copia difiere del control vigente. Mantenerla aislada.');
        const referencias = await operativas(clientes, plan, fuente);
        const firma = huella([plan.origen, fuente.oid, fuente.registro, plan.destino, copia.oid, copia.registro,
            resumen, referencias]);
        const aplicar = plan.modo === '--apply';
        const cambiar = plan.modo !== '--comprobar' && aplicar !== vinculada;
        exigir(plan.modo === '--comprobar' || firma === plan.aprobacion, 'La huella del plan cambió.');
        if (cambiar) {
            const previo = vinculada ? copia.registro : fuente.registro;
            const nuevo = aplicar ? copia.registro : fuente.registro;
            // La función de altas resuelve sus tablas en public. Forzar su ejecución
            // antes del cotejo final sin deshabilitar la restricción diferida.
            await copia.cliente.query('SET LOCAL search_path = pg_catalog, public, pg_temp');
            await copia.cliente.query('SET CONSTRAINTS ALL IMMEDIATE');
            for (const n of fuente.negocios) {
                const { rowCount } = await copia.cliente.query(`
                    UPDATE public.control_tenants SET registro_oid = $1
                    WHERE tenant_id = $2 AND registro_oid = $3 AND base_oid IS NOT DISTINCT FROM $4
                      AND database_name = $5 AND estado = $6 AND generacion_acceso = $7`,
                [nuevo, n.tenant_id, previo, n.base_oid, n.database_name, n.estado, n.generacion_acceso]);
                exigir(rowCount === 1, 'No se pudo conciliar exactamente una asociación.');
            }
            await copia.cliente.query('SET LOCAL search_path = pg_catalog');
            const { rows: [r] } = await copia.cliente.query(`
                SELECT count(*)::int AS total, bool_and(registro_oid = $1) AS uniforme FROM public.control_tenants`, [nuevo]);
            exigir(r.uniforme && r.total === fuente.negocios.length && resumen === await contenido(copia),
                'El cotejo final de la copia no coincide.');
            for (const cliente of clientes) await cliente.query('SELECT 1');
            await copia.cliente.query('COMMIT');
        }
        return { accion: plan.modo, huella: firma, registros: fuente.negocios.length, bases: referencias.length,
            cambios: cambiar ? fuente.negocios.length : 0, vinculada: cambiar ? aplicar : vinculada };
    } finally {
        for (const cliente of clientes.reverse()) {
            try { await cliente.query('ROLLBACK'); cliente.release(); }
            catch (error) { cliente.release(error); }
        }
    }
}

if (require.main === module) {
    conciliarControl(process.argv.slice(2))
        .then(resultado => console.log(JSON.stringify(resultado)))
        .finally(cerrarPoolsPostgres)
        .catch(error => {
            console.error(error instanceof ErrorConciliacion ? error.message : 'Conciliación detenida. Comprobar el estado antes de reintentar.');
            process.exitCode = 1;
        });
}

module.exports = { conciliarControl };
