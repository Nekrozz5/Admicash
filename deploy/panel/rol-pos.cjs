'use strict';

// Plan sin contraseñas. El alta de la clave y LOGIN se autorizan fuera de este CLI.
const rol = 'admicash_pos_web';
const permisosPos = {
    // El registro de la web actual usa SELECT *. Una nueva columna requiere revisión.
    control_tenants: {
        SELECT: 'tenant_id nombre slug database_name database_secret_ref plan estado schema_version ultimo_backup_exitoso ultimo_error_provisionamiento provisionamiento_iniciado_en creado_en actualizado_en base_oid generacion_acceso registro_oid'
    },
    soporte_casos: {
        SELECT: 'id numero tenant_id solicitante asunto responsable estado creado_en actualizado_en cerrado_en',
        INSERT: 'id tenant_id solicitante asunto',
        UPDATE: 'actualizado_en estado cerrado_en'
    },
    soporte_historial: {
        SELECT: 'id orden tenant_id caso_id solicitante titular operacion_id tipo interno texto instante',
        INSERT: 'id tenant_id caso_id solicitante titular operacion_id tipo texto'
    },
    soporte_limites: { SELECT: 'clave inicio cantidad', INSERT: 'clave inicio cantidad', UPDATE: 'inicio cantidad' },
    plataforma_eventos: { INSERT: 'id actor operacion destino resultado motivo correlacion' }
};

function contrato(manual) {
    if (!manual) return permisosPos;
    if (process.env.NODE_ENV !== 'test') throw new Error('Vigencia manual solo en ensayo.');
    return {
        control_tenants: permisosPos.control_tenants,
        plataforma_vigencia_manual: { SELECT: 'tenant_id suspendida' }
    };
}

// Los predicados por nombre pueden restaurarse en una base aislada sin copiar
// cuentas ni ACL. El propietario conserva el respaldo íntegro de las tablas.
function plan({ vigenciaManual = false } = {}) {
    const sql = [
        "SET LOCAL lock_timeout = '3s'",
        "SET LOCAL statement_timeout = '10s'",
        'SET LOCAL search_path = pg_catalog',
        `CREATE ROLE ${rol} NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
        `GRANT CONNECT ON DATABASE control_plane TO ${rol}`,
        `GRANT USAGE ON SCHEMA public TO ${rol}`
    ];
    if (!vigenciaManual) sql.push(
        'ALTER TABLE public.soporte_historial ENABLE ROW LEVEL SECURITY',
        `CREATE POLICY historial_visible ON public.soporte_historial FOR SELECT
            USING (current_user = '${rol}' AND NOT interno)`,
        `CREATE POLICY historial_alta ON public.soporte_historial FOR INSERT
            WITH CHECK (current_user = '${rol}' AND titular IS NULL AND tipo IN ('crear','comentar','cerrar','reabrir'))`,
        'ALTER TABLE public.plataforma_eventos ENABLE ROW LEVEL SECURITY',
        `CREATE POLICY eventos_alta ON public.plataforma_eventos FOR INSERT
            WITH CHECK (current_user = 'admicash_panel_web' OR
                (current_user = '${rol}' AND actor IS NULL AND destino IS NOT NULL AND operacion IN
                    ('soporte.local.listar','soporte.local.detalle','soporte.local.crear',
                     'soporte.local.comentar','soporte.local.cerrar','soporte.local.reabrir')))`
    );
    for (const [tabla, acciones] of Object.entries(contrato(vigenciaManual))) {
        for (const [accion, lista] of Object.entries(acciones)) {
            sql.push(`GRANT ${accion} (${lista.split(' ').join(', ')}) ON public.${tabla} TO ${rol}`);
        }
    }
    return sql.join(';\n') + ';';
}

async function verificar(c, { vigenciaManual = false } = {}) {
    const permisos = contrato(vigenciaManual);
    const { rows: [r] } = await c.query(`
        SELECT current_database()='control_plane' AND session_user=current_user
          AND rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)
          AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
          AND NOT has_database_privilege(current_database(),'CREATE,TEMPORARY')
          AND NOT EXISTS (SELECT FROM pg_namespace WHERE has_schema_privilege(oid,'CREATE'))
          AND NOT EXISTS (SELECT FROM pg_database WHERE datallowconn AND NOT datistemplate
              AND datname NOT IN ('control_plane','postgres','rdsadmin') AND has_database_privilege(oid,'CONNECT'))
          AND CASE WHEN $2::boolean THEN NOT row_security_active(to_regclass('public.plataforma_vigencia_manual'))
              ELSE row_security_active(to_regclass('public.soporte_historial'))
                  AND row_security_active('public.plataforma_eventos') END AS ok
        FROM pg_roles r WHERE rolname=current_user AND rolname=$1`, [rol, vigenciaManual]);
    if (!r?.ok) throw new Error('Atributos o aislamiento del rol POS incorrectos.');
    const esperados = new Set();
    for (const [tabla, acciones] of Object.entries(permisos)) {
        for (const [accion, lista] of Object.entries(acciones)) {
            for (const campo of lista.split(' ')) esperados.add([tabla, accion, campo].join('.'));
        }
    }
    const { rows } = await c.query(`
        SELECT n.nspname AS esquema, t.relname AS tabla, a.attname AS campo,
            has_table_privilege(t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR
            CASE WHEN current_setting('server_version_num')::int >= 170000
                THEN has_table_privilege(t.oid, 'MAINTAIN') ELSE false END OR
            has_column_privilege(t.oid,a.attnum,'REFERENCES,SELECT WITH GRANT OPTION,INSERT WITH GRANT OPTION,UPDATE WITH GRANT OPTION') AS exceso,
            has_column_privilege(t.oid,a.attnum,'SELECT') AS leer,
            has_column_privilege(t.oid,a.attnum,'INSERT') AS insertar,
            has_column_privilege(t.oid,a.attnum,'UPDATE') AS cambiar
        FROM pg_class t JOIN pg_namespace n ON t.relnamespace=n.oid
        JOIN pg_attribute a ON t.oid=a.attrelid AND a.attnum>0 AND NOT a.attisdropped
        WHERE t.relkind IN ('r','p','v','m','f') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'`);
    for (const f of rows) {
        if (f.exceso) throw new Error('Permisos generales del POS.');
        for (const [accion, valor] of [['SELECT', f.leer], ['INSERT', f.insertar], ['UPDATE', f.cambiar]]) {
            if (valor !== (f.esquema === 'public' && esperados.delete([f.tabla, accion, f.campo].join('.')))) {
                throw new Error('Concesión del POS inesperada.');
            }
        }
    }
    if (esperados.size) throw new Error('Faltan columnas del POS.');
    // Mantener la consulta de resolución que usa la web, sin devolver datos a la consola.
    await c.query('SELECT * FROM public.control_tenants LIMIT 0');
}

module.exports = { plan, verificar, rol };
if (require.main === module) {
    if (process.argv.length !== 3 || process.argv[2] !== '--plan') process.exitCode = 2;
    else console.log('BEGIN;\n' + plan() + '\nCOMMIT;');
}
