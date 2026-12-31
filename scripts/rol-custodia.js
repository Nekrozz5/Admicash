'use strict';

// Conexión de mantenimiento separada. El CLI solo imprime el plan, sin clave ni LOGIN.
const rol = 'admicash_panel_custodia';
const permisos = {
    control_tenants: { SELECT: 'slug' },
    plataforma_identidad: { SELECT: 'id titular estado password_hash', UPDATE: 'estado factor ultimo_paso' },
    plataforma_sesiones: { SELECT: 'actor revocada_en', UPDATE: 'revocada_en' },
    plataforma_retos: {
        SELECT: 'actor resumen fase expira_en consumido_en factor',
        INSERT: 'actor resumen fase expira_en', UPDATE: 'consumido_en factor'
    },
    plataforma_reservas: {
        SELECT: 'actor consumido_en invalidado_en', INSERT: 'actor resumen', UPDATE: 'invalidado_en'
    },
    plataforma_eventos: {
        SELECT: 'id operacion destino resultado motivo instante',
        INSERT: 'id operacion destino resultado motivo correlacion'
    }
};

function planCustodia() {
    // Sin TO <rol> para poder restaurar las políticas en una copia sin roles de destino.
    const condicion = `current_user = '${rol}' AND actor IS NULL AND destino IS NOT NULL AND (
        (operacion IN ('bloquear','custodia.solicitar','custodia.confirmar')
            AND resultado='aceptado' AND motivo='custodia')
        OR (operacion='custodia.solicitar' AND resultado='rechazado' AND motivo='limite')
        OR (operacion='custodia.confirmar' AND resultado='rechazado' AND motivo IN ('vigencia','credencial')))`;
    const sql = [
        'BEGIN', "SET LOCAL lock_timeout='3s'", "SET LOCAL statement_timeout='10s'",
        'SET LOCAL search_path=pg_catalog',
        `DO $$ BEGIN
            IF current_database()<>'control_plane' OR to_regclass('public.schema_migrations') IS NOT NULL
                OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.plataforma_eventos'::regclass)
                OR (SELECT count(*) FROM pg_policy WHERE polrelid='public.plataforma_eventos'::regclass)<>2
                OR EXISTS (SELECT FROM pg_policy WHERE polrelid='public.plataforma_eventos'::regclass
                    AND polname NOT IN ('eventos_panel','eventos_alta'))
            THEN RAISE EXCEPTION 'Destino o políticas incompatibles'; END IF;
        END $$`,
        `CREATE ROLE ${rol} NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
        `GRANT CONNECT ON DATABASE control_plane TO ${rol}`,
        `GRANT USAGE ON SCHEMA public TO ${rol}`,
        `CREATE POLICY custodia_leer ON public.plataforma_eventos FOR SELECT USING (${condicion})`,
        `CREATE POLICY custodia_insertar ON public.plataforma_eventos FOR INSERT WITH CHECK (${condicion})`
    ];
    for (const [tabla, acciones] of Object.entries(permisos)) {
        for (const [accion, campos] of Object.entries(acciones)) {
            sql.push(`GRANT ${accion} (${campos.split(' ').join(', ')}) ON public.${tabla} TO ${rol}`);
        }
    }
    return sql.join(';\n') + ';\nCOMMIT;';
}

async function verificarCustodia(client) {
    const { rows: [r] } = await client.query(`
        SELECT current_database()='control_plane' AND session_user=current_user AND rolcanlogin
            AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)
            AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
            AND NOT has_database_privilege(current_database(),'CREATE,TEMPORARY')
            AND NOT EXISTS (SELECT FROM pg_namespace WHERE has_schema_privilege(oid,'CREATE'))
            AND NOT EXISTS (SELECT FROM pg_database WHERE datallowconn AND NOT datistemplate
                AND datname NOT IN ('control_plane','postgres','rdsadmin') AND has_database_privilege(oid,'CONNECT'))
            AND row_security_active('public.plataforma_eventos')
            AND (SELECT array_agg(polname::text ORDER BY polname) FROM pg_policy
                WHERE polrelid='public.plataforma_eventos'::regclass) =
                ARRAY['custodia_insertar','custodia_leer','eventos_alta','eventos_panel'] AS ok
        FROM pg_roles r WHERE rolname=current_user AND rolname=$1`, [rol]);
    if (!r?.ok) return false;
    const esperados = new Set();
    for (const [tabla, acciones] of Object.entries(permisos)) {
        for (const [accion, campos] of Object.entries(acciones)) {
            for (const campo of campos.split(' ')) esperados.add([tabla, accion, campo].join('.'));
        }
    }
    const { rows } = await client.query(`
        SELECT n.nspname AS esquema, t.relname AS tabla, a.attname AS campo,
            has_table_privilege(t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR
            has_column_privilege(t.oid,a.attnum,'REFERENCES,SELECT WITH GRANT OPTION,INSERT WITH GRANT OPTION,UPDATE WITH GRANT OPTION') AS exceso,
            has_column_privilege(t.oid,a.attnum,'SELECT') AS leer,
            has_column_privilege(t.oid,a.attnum,'INSERT') AS insertar,
            has_column_privilege(t.oid,a.attnum,'UPDATE') AS cambiar
        FROM pg_class t JOIN pg_namespace n ON t.relnamespace=n.oid
        JOIN pg_attribute a ON t.oid=a.attrelid AND a.attnum>0 AND NOT a.attisdropped
        WHERE t.relkind IN ('r','p','v','m','f') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'`);
    for (const f of rows) {
        if (f.exceso) return false;
        for (const [accion, valor] of [['SELECT', f.leer], ['INSERT', f.insertar], ['UPDATE', f.cambiar]]) {
            if (valor !== (f.esquema === 'public' && esperados.delete([f.tabla, accion, f.campo].join('.')))) return false;
        }
    }
    return esperados.size === 0;
}

if (require.main === module) {
    if (process.argv.length === 3 && process.argv[2] === '--plan') console.log(planCustodia());
    else process.exitCode = 2;
}

module.exports = { planCustodia, verificarCustodia, rol };
