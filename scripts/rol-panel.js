// Rol SQL exclusivo del panel. El CLI imprime el plan o hace una verificación
// de lectura. Nunca aplica concesiones, crea claves ni abre el servicio.
'use strict';

const { obtenerPool, cerrarPoolsPostgres } = require('../database/postgres');

const rol = 'admicash_panel_web';
// Listas cerradas. No se interpolan nombres, identificadores ni SQL del entorno.
const basePanel = {
    control_tenants: {
        SELECT: 'tenant_id nombre slug estado schema_version ultimo_error_provisionamiento ultimo_backup_exitoso registro_oid'
    },
    plataforma_identidad: {
        SELECT: 'id titular usuario password_hash estado permisos factor ultimo_paso',
        UPDATE: 'password_hash estado factor ultimo_paso'
    },
    plataforma_retos: {
        SELECT: 'resumen actor fase expira_en consumido_en factor',
        INSERT: 'resumen actor fase expira_en factor', UPDATE: 'consumido_en factor'
    },
    plataforma_reservas: {
        SELECT: 'resumen actor consumido_en invalidado_en', INSERT: 'resumen actor',
        UPDATE: 'consumido_en invalidado_en'
    },
    plataforma_sesiones: {
        SELECT: 'resumen actor mfa_en actividad_en revocada_en',
        INSERT: 'resumen actor mfa_en actividad_en', UPDATE: 'actividad_en revocada_en'
    },
    plataforma_limites: {
        SELECT: 'clave fallos bloqueo_hasta', INSERT: 'clave fallos bloqueo_hasta',
        UPDATE: 'fallos bloqueo_hasta', DELETE: true
    },
    plataforma_eventos: {
        INSERT: 'id actor operacion destino resultado motivo correlacion'
    }
};

function contrato(manual) {
    if (!manual) return basePanel;
    exigir(process.env.NODE_ENV === 'test');
    const cambios = 'revision operacion_id tipo vence_el dia_ancla suspendida';
    return {
        ...basePanel,
        plataforma_vigencia_manual: {
            SELECT: 'tenant_id ' + cambios, INSERT: 'tenant_id ' + cambios, UPDATE: cambios
        }
    };
}

function planRol({ vigenciaManual = false } = {}) {
    const sql = [
        'BEGIN',
        'SET LOCAL search_path = pg_catalog',
        `CREATE ROLE ${rol} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
        `GRANT USAGE ON SCHEMA public TO ${rol}`
    ];
    for (const [tabla, operaciones] of Object.entries(contrato(vigenciaManual))) {
        for (const [accion, campos] of Object.entries(operaciones)) {
            const lista = campos === true ? '' : ' (' + campos.split(' ').join(', ') + ')';
            sql.push(`GRANT ${accion}${lista} ON public.${tabla} TO ${rol}`);
        }
    }
    return sql.join(';\n') + ';\nCOMMIT;';
}

function exigir(ok) {
    if (!ok) throw new Error('El rol del panel no cumple el contrato de acceso.');
}

async function verificarRol(pool, base, { vigenciaManual = false } = {}) {
    const permisos = contrato(vigenciaManual);
    exigir(process.env.PANEL_HABILITADO === 'false' && (base === 'control_plane' ||
        (process.env.NODE_ENV === 'test' && process.env.POSTGRES_TEST_URL && /^pos_f3_[a-f0-9]{20}_[01]$/.test(base))));
    const client = await pool.connect();
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await client.query('SET LOCAL search_path = pg_catalog');
        await client.query("SET LOCAL statement_timeout = '5s'");
        const { rows: [estado] } = await client.query(`
            SELECT current_database() = $1 AND current_user = $2 AND session_user = current_user
                AND rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)
                AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
                AND NOT has_database_privilege(current_database(), 'CREATE,TEMPORARY')
                AND NOT EXISTS (SELECT FROM pg_namespace WHERE has_schema_privilege(oid, 'CREATE'))
                AND has_schema_privilege('public', 'USAGE')
                AND NOT EXISTS (SELECT FROM pg_database
                    WHERE datname <> current_database() AND datallowconn AND NOT datistemplate
                      AND datname NOT IN ('postgres','rdsadmin') AND has_database_privilege(oid, 'CONNECT'))
                AS limitado
            FROM pg_roles r WHERE rolname = current_user`, [base, rol]);
        exigir(estado?.limitado);
        if (vigenciaManual) {
            const { rows: [manual] } = await client.query(`
                SELECT NOT row_security_active('public.plataforma_vigencia_manual')
                    AND EXISTS (SELECT FROM pg_index WHERE indisvalid AND indisunique
                        AND indrelid = 'public.plataforma_eventos'::regclass
                        AND indexrelid = to_regclass('public.vigencia_operacion_unica'))
                    AND EXISTS (SELECT FROM pg_trigger WHERE tgrelid = 'public.plataforma_eventos'::regclass
                        AND tgname = 'plataforma_eventos_inmutables' AND tgenabled = 'O') AS ok`);
            exigir(manual?.ok);
        }
        // Las concesiones por tabla también alcanzarían columnas que se agreguen
        // en el futuro. DELETE sobre los límites es la única excepción prevista.
        const { rows } = await client.query(`
            SELECT n.nspname AS esquema, c.relname AS tabla, c.relkind AS tipo, a.attname AS campo,
                c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
                    OR has_table_privilege(c.oid, 'SELECT,INSERT,UPDATE,TRUNCATE,TRIGGER,REFERENCES')
                    OR CASE WHEN current_setting('server_version_num')::int >= 170000
                        THEN has_table_privilege(c.oid, 'MAINTAIN') ELSE false END
                    OR has_column_privilege(c.oid, a.attnum, 'REFERENCES')
                    OR has_column_privilege(c.oid, a.attnum, 'SELECT WITH GRANT OPTION,INSERT WITH GRANT OPTION,UPDATE WITH GRANT OPTION')
                    OR has_table_privilege(c.oid, 'DELETE WITH GRANT OPTION') AS exceso,
                has_column_privilege(c.oid, a.attnum, 'SELECT') AS lectura,
                has_column_privilege(c.oid, a.attnum, 'INSERT') AS alta,
                has_column_privilege(c.oid, a.attnum, 'UPDATE') AS cambio,
                has_table_privilege(c.oid, 'DELETE') AS baja
            FROM pg_class c JOIN pg_namespace n ON c.relnamespace = n.oid
            JOIN pg_attribute a ON c.oid = a.attrelid AND a.attnum > 0 AND NOT a.attisdropped
            WHERE c.relkind IN ('r','p','v','m','f') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'`);
        const esperados = new Set();
        for (const [tabla, operaciones] of Object.entries(permisos)) {
            for (const [accion, columnas] of Object.entries(operaciones)) {
                if (accion !== 'DELETE') for (const c of columnas.split(' ')) esperados.add([tabla, accion, c].join('.'));
            }
        }
        for (const fila of rows) {
            const { tabla, campo, lectura, alta, cambio, baja } = fila;
            const conocida = fila.esquema === 'public' && Object.hasOwn(permisos, tabla);
            exigir(!fila.exceso && (!conocida || fila.tipo === 'r'));
            exigir(baja === (conocida && permisos[tabla].DELETE === true));
            for (const [accion, valor] of [['SELECT', lectura], ['INSERT', alta], ['UPDATE', cambio]]) {
                exigir(valor === (conocida && esperados.delete([tabla, accion, campo].join('.'))));
            }
        }
        exigir(esperados.size === 0);
        return { rolVerificado: true, tablas: Object.keys(permisos).length };
    } finally {
        try { await client.query('ROLLBACK'); client.release(); }
        catch (error) { client.release(error); throw error; }
    }
}

async function ejecutar(args) {
    if (args.length === 1 && args[0] === '--plan') return console.log(planRol());
    exigir(args.length === 1 && args[0] === '--comprobar' && process.env.PANEL_HABILITADO === 'false');
    const url = new URL(process.env.CONTROL_DATABASE_URL);
    exigir(['postgres:', 'postgresql:'].includes(url.protocol) && url.hostname && url.pathname === '/control_plane'
        && url.username === rol && !url.search && !url.hash && process.env.PG_SSL === 'true');
    console.log(JSON.stringify(await verificarRol(obtenerPool(url.href, { max: 1 }), 'control_plane')));
}

if (require.main === module) {
    ejecutar(process.argv.slice(2)).finally(cerrarPoolsPostgres).catch(() => {
        console.error('No se verificó el rol del panel. Mantener el ingreso cerrado.');
        process.exitCode = 1;
    });
}

module.exports = { planRol, verificarRol };
