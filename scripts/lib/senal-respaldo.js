'use strict';

const { enTransaccionPostgres } = require('../../database/postgres');
const { obtenerTenantPorId } = require('../../server/tenancy/tenant-registry');

// Extensión optativa de D08. El ejecutor de copias nunca instala objetos.
const tablas = `
    SELECT c.oid, n.nspname, c.relname FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind IN ('r','p') AND n.nspname !~ '^pg_'
      AND n.nspname <> 'information_schema'
      AND (n.nspname, c.relname) <> ('respaldo_d08', 'cambios')`;

async function leerSenal(cliente) {
    const { rows: [base] } = await cliente.query(`
        SELECT to_regclass('respaldo_d08.cambios') IS NOT NULL AS instalada
    `);
    if (!base.instalada) return null;
    const { rows: [estado] } = await cliente.query(`
        WITH tablas AS (${tablas}), activos AS (
            SELECT tgrelid, tgtype, tgfoid, xmin::text AS cambio FROM pg_catalog.pg_trigger
            WHERE tgenabled='A' AND NOT tgisinternal AND tgqual IS NULL AND tgattr=''::int2vector
        )
        SELECT NOT EXISTS (
            SELECT FROM tablas WHERE NOT EXISTS (
                SELECT FROM activos WHERE tgrelid=tablas.oid AND tgtype=60
                    AND tgfoid='respaldo_d08.marcar()'::regprocedure
            )
        ) AND EXISTS (
            SELECT FROM activos WHERE tgrelid=coalesce(to_regclass('operacion.cajas'), 'public.cajas'::regclass)
                AND tgtype=21 AND tgfoid='respaldo_d08.turno()'::regprocedure
        ) AS completa,
        (SELECT jsonb_agg(jsonb_build_array(tgrelid, cambio) ORDER BY tgrelid)
            FROM activos WHERE tgfoid='respaldo_d08.marcar()'::regprocedure) AS disparadores,
        (SELECT jsonb_agg(jsonb_build_array(grupo, revision::text) ORDER BY grupo) FROM respaldo_d08.cambios) AS revisiones
    `);
    // Desactivar y volver a activar un disparador también invalida la vía rápida.
    return estado.completa ? estado : null;
}

async function instalarSenalEnPrueba(pool, tenantId) {
    if (process.env.NODE_ENV !== 'test' || !process.env.POSTGRES_TEST_URL ||
        !new URL(process.env.POSTGRES_TEST_URL).searchParams.get('host')?.startsWith('/')) {
        throw new Error('La señal de D08 solo se instala en el laboratorio.');
    }
    const registro = await obtenerTenantPorId(tenantId);
    await enTransaccionPostgres(pool, async cliente => {
        await cliente.query("SELECT pg_advisory_xact_lock(hashtextextended(current_schema() || ':migraciones-tenant', 0))");
        const { rows: [base] } = await cliente.query(`
            SELECT oid, datname, inet_server_addr() IS NULL AND to_regclass('public.control_tenants') IS NULL
                AS operativa FROM pg_catalog.pg_database WHERE datname=current_database()
        `);
        if (!base.operativa || !/^pos_f3_[a-f0-9]{20}_\d+$/.test(base.datname) ||
            registro?.database_name !== base.datname || registro.base_oid !== base.oid || registro.schema_version !== 30) {
            throw new Error('Destino de D08 incompatible.');
        }
        const { rows } = await cliente.query('SELECT version FROM public.schema_migrations ORDER BY version');
        if (rows.length !== 30 || rows.some((r, i) => r.version !== i + 1)) throw new Error('Se requiere v30.');
        if (await leerSenal(cliente)) return;
        // Una transacción utiliza siempre la misma fila. Evitar una fila global
        // compartida por todas las cajas y una cola que crezca con cada venta.
        await cliente.query(`
            CREATE SCHEMA respaldo_d08;
            REVOKE ALL ON SCHEMA respaldo_d08 FROM PUBLIC;
            CREATE TABLE respaldo_d08.cambios (
                grupo smallint PRIMARY KEY CHECK (grupo BETWEEN 0 AND 63),
                revision bigint NOT NULL
            );
            CREATE FUNCTION respaldo_d08.marcar() RETURNS trigger LANGUAGE plpgsql
            SECURITY DEFINER SET search_path=pg_catalog AS $$
            DECLARE id bigint := txid_current();
            BEGIN
                INSERT INTO respaldo_d08.cambios AS c (grupo,revision) VALUES (id % 64, id)
                ON CONFLICT (grupo) DO UPDATE SET revision=excluded.revision
                WHERE c.revision IS DISTINCT FROM excluded.revision;
                RETURN NULL;
            END $$;
            REVOKE ALL ON FUNCTION respaldo_d08.marcar() FROM PUBLIC;
            CREATE FUNCTION respaldo_d08.turno() RETURNS trigger LANGUAGE plpgsql
            SET search_path=pg_catalog AS $$
            BEGIN
                IF TG_OP='INSERT' OR OLD.estado IS DISTINCT FROM NEW.estado THEN
                    PERFORM pg_notify('d08_turno', '');
                END IF;
                RETURN NULL;
            END $$;
            REVOKE ALL ON FUNCTION respaldo_d08.turno() FROM PUBLIC;
            DO $$
            DECLARE t record;
            BEGIN
                FOR t IN ${tablas} ORDER BY c.oid LOOP
                    EXECUTE format('CREATE TRIGGER d08_cambio AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE
                        ON %I.%I FOR EACH STATEMENT EXECUTE FUNCTION respaldo_d08.marcar()', t.nspname, t.relname);
                    EXECUTE format('ALTER TABLE %I.%I ENABLE ALWAYS TRIGGER d08_cambio', t.nspname, t.relname);
                END LOOP;
                EXECUTE format('CREATE TRIGGER d08_turno AFTER INSERT OR UPDATE ON %s
                    FOR EACH ROW EXECUTE FUNCTION respaldo_d08.turno()',
                    coalesce(to_regclass('operacion.cajas'), 'public.cajas'::regclass));
                EXECUTE format('ALTER TABLE %s ENABLE ALWAYS TRIGGER d08_turno',
                    coalesce(to_regclass('operacion.cajas'), 'public.cajas'::regclass));
            END $$;
        `);
        if (!await leerSenal(cliente)) throw new Error('Instalación de D08 incompleta.');
    });
}

module.exports = { instalarSenalEnPrueba, leerSenal };
