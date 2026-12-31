'use strict';

// Mantenimiento puntual. Las revisiones periódicas de r5 siguen cotejando el
// inventario completo. No se instala el indicador experimental de escrituras.
const { Pool } = require('pg');
const { obtenerPool, enTransaccionPostgres, cerrarPoolsPostgres, obtenerSslDesdeEntorno } = require('../database/postgres');
const { obtenerTenantPorSlug, obtenerPoolTenant } = require('../server/tenancy/tenant-registry');
const { configurarResolverSecretsManagerDesdeEntorno } = require('../server/tenancy/aws-secrets-manager');
const { validarPiloto } = require('./lib/pareja-recuperacion');

const cuerpo = `BEGIN
    IF TG_OP = 'INSERT' OR NEW.estado IS DISTINCT FROM OLD.estado THEN
        PERFORM pg_catalog.pg_notify('d08_turno', '');
    END IF;
    RETURN NULL;
END`;

async function revisar(cliente, registro) {
    const { rows: [fila] } = await cliente.query(`
        SELECT current_user AS rol, d.oid=$1 AND d.datname=$2 AND
            to_regclass('public.control_tenants') IS NULL AND
            (SELECT array_agg(version::int ORDER BY version) FROM public.schema_migrations)
                = ARRAY(SELECT generate_series(1,30)) AND
            EXISTS (SELECT FROM public.cajas_fisicas WHERE activa=1) AND
            EXISTS (SELECT FROM public.usuarios WHERE tenant_id=$3) AND
            NOT EXISTS (SELECT FROM public.usuarios WHERE tenant_id IS DISTINCT FROM $3) AS valida,
            n.nspname AS esquema, c.oid AS tabla,
            to_regnamespace('avisos_d08') IS NOT NULL AS ocupado,
            t.oid IS NOT NULL AS existe,
            t.tgenabled='A' AND NOT t.tgisinternal AND t.tgtype=21 AND t.tgqual IS NULL
                AND t.tgattr=''::int2vector AND t.tgnargs=0 AND NOT p.prosecdef
                AND p.prosrc=$4 AND p.proname='turno' AND p.pronamespace=to_regnamespace('avisos_d08')
                AND p.proconfig=ARRAY['search_path=pg_catalog'] AND l.lanname='plpgsql' AS correcta
        FROM pg_catalog.pg_database d
        JOIN pg_catalog.pg_class c ON c.oid=coalesce(to_regclass('operacion.cajas'),'public.cajas'::regclass)
            AND c.relname='cajas' AND c.relkind='r'
        JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace AND n.nspname IN ('public','operacion')
        LEFT JOIN pg_catalog.pg_trigger t ON t.tgrelid=c.oid AND t.tgname='d08_turno'
        LEFT JOIN pg_catalog.pg_proc p ON p.oid=t.tgfoid
        LEFT JOIN pg_catalog.pg_language l ON l.oid=p.prolang
        WHERE d.datname=current_database()
    `, [registro.base_oid, registro.database_name, registro.tenant_id, cuerpo]);
    if (!fila?.valida) throw new Error('Base, historial, estación o usuarios incompatibles.');
    if ((fila.existe || fila.ocupado) && !fila.correcta) throw new Error('Conflicto con la señal existente.');
    return fila;
}

async function gestionarTurnos({ slug, piloto, desde, mantenimiento }) {
    validarPiloto(piloto);
    if (slug !== 'cafeteria' && slug !== piloto) throw new Error('Fuera de la pareja autorizada.');
    const registro = await obtenerTenantPorSlug(slug);
    if (!registro || registro.schema_version !== 30 || registro.slug !== slug) throw new Error('Se requiere un negocio activo v30.');
    const app = await obtenerPoolTenant(registro);
    const previa = await revisar(app, registro);
    if (desde === undefined) return previa.correcta ? 'instalada' : 'ausente';
    if (typeof desde !== 'string' || !Number.isFinite(Date.parse(desde)) || new Date(desde).toISOString() !== desde) {
        throw new Error('Se requiere el inicio UTC de la copia previa.');
    }
    const control = obtenerPool(process.env.CONTROL_DATABASE_URL);
    return enTransaccionPostgres(control, async central => {
        // No permitir una suspensión, reasignación o cambio de generación durante el DDL.
        await central.query("SET LOCAL statement_timeout='5s'; SET LOCAL search_path=pg_catalog");
        const vigente = await central.query(`
            SELECT 1 FROM public.control_tenants
            WHERE tenant_id=$1 AND slug=$2 AND estado='activo' AND schema_version=30
              AND registro_oid='public.control_tenants'::regclass::oid AND base_oid=$3 AND database_name=$4
              AND generacion_acceso=$5 AND database_secret_ref IS NOT DISTINCT FROM $6
              AND $7::timestamptz >= now() - interval '30 minutes'
              AND ultimo_backup_exitoso BETWEEN $7::timestamptz AND now()
            FOR SHARE NOWAIT
        `, [registro.tenant_id, slug, registro.base_oid, registro.database_name,
            registro.generacion_acceso, registro.database_secret_ref, desde]);
        if (vigente.rowCount !== 1) throw new Error('Revisar identidad y copia previa.');
        return enTransaccionPostgres(mantenimiento, async cliente => {
            await cliente.query("SET LOCAL lock_timeout='1s'; SET LOCAL statement_timeout='5s'; SET LOCAL search_path=pg_catalog");
            await cliente.query("SELECT pg_advisory_xact_lock(hashtextextended('public:migraciones-tenant', 0))");
            const actual = await revisar(cliente, registro);
            if (actual.rol === previa.rol || actual.tabla !== previa.tabla) throw new Error('Se requiere un rol de mantenimiento separado sobre la misma tabla.');
            if (actual.correcta) return 'instalada';
            const tabla = actual.esquema === 'operacion' ? 'operacion.cajas' : 'public.cajas';
            await cliente.query(`
                LOCK TABLE ${tabla} IN SHARE ROW EXCLUSIVE MODE NOWAIT;
                CREATE SCHEMA avisos_d08;
                REVOKE ALL ON SCHEMA avisos_d08 FROM PUBLIC;
                CREATE FUNCTION avisos_d08.turno() RETURNS trigger LANGUAGE plpgsql
                    SECURITY INVOKER SET search_path=pg_catalog AS $$${cuerpo}$$;
                REVOKE ALL ON FUNCTION avisos_d08.turno() FROM PUBLIC;
                CREATE TRIGGER d08_turno AFTER INSERT OR UPDATE ON ${tabla}
                    FOR EACH ROW EXECUTE FUNCTION avisos_d08.turno();
                ALTER TABLE ${tabla} ENABLE ALWAYS TRIGGER d08_turno
            `);
            const final = await revisar(cliente, registro);
            if (!final.correcta || final.tabla !== previa.tabla) throw new Error('Señal incompleta.');
            return 'creada';
        });
    });
}

async function main(args) {
    const [slug, modo, desde] = args;
    const piloto = validarPiloto(process.env.RESTORE_PILOT_SLUG);
    if (!(args.length === 1 || (args.length === 3 && modo === '--apply')) ||
        ![piloto, 'cafeteria'].includes(slug) || process.env.AWS_REGION !== 'us-east-2' ||
        process.env.PG_SSL !== 'true' || !configurarResolverSecretsManagerDesdeEntorno()) {
        throw new Error('Configuración de mantenimiento incorrecta.');
    }
    let mantenimiento;
    try {
        if (modo === '--apply') {
            const t = await obtenerTenantPorSlug(slug);
            const { RDS_MASTER_HOST: host, RDS_MASTER_USERNAME: user, RDS_MASTER_PASSWORD: password } = process.env;
            if (!host || !user || !password || !t || !t.database_name || !/^[a-z_][a-z0-9_]{0,62}$/.test(t.database_name) ||
                ['postgres', 'template0', 'template1'].includes(t.database_name)) throw new Error('Destino incorrecto.');
            mantenimiento = new Pool({ host, user, password, database: t.database_name,
                port: Number(process.env.RDS_MASTER_PORT || 5432), max: 1,
                connectionTimeoutMillis: 5000, ssl: obtenerSslDesdeEntorno() });
        }
        const estado = await gestionarTurnos({ slug, piloto, desde, mantenimiento });
        console.log(JSON.stringify({ evento: 'senal_turnos', estado }));
    } finally {
        await mantenimiento?.end();
    }
}

if (require.main === module) {
    main(process.argv.slice(2)).finally(cerrarPoolsPostgres).catch(() => {
        console.error('Señal no confirmada. Revisar destino, permisos, conflictos y corte antes de repetir.');
        process.exitCode = 1;
    });
}

module.exports = { gestionarTurnos };
