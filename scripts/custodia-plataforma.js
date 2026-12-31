'use strict';

// Mantenimiento privado del control. Nunca importar desde la web ni usar con tráfico abierto.
const { randomUUID } = require('node:crypto');
const bcrypt = require('bcryptjs');
const { obtenerPool, enTransaccionPostgres, cerrarPoolsPostgres } = require('../database/postgres');
const { hayConflictoPanel } = require('../server/tenancy/tenant-registry');
const { verificarCustodia } = require('./rol-custodia');
const { aleatorio, resumen, cifrarFactor, verificarFactor } = require('../server/lib/sesion-plataforma');
const {
    PLAZO_MS, campos, destinoValido, solicitudValida, publica, verificar, ejecutarPrivado, fallo
} = require('./lib/autorizacion-custodia');

const OPERACIONES = new Set(['--bloquear', '--solicitar', '--confirmar']);

function esControlTemporal(base) {
    if (process.env.NODE_ENV !== 'test' || !process.env.POSTGRES_TEST_URL
        || !/^pos_f3_[a-f0-9]{20}_0$/.test(base)) return false;
    const temporal = new URL(process.env.POSTGRES_TEST_URL);
    if (temporal.pathname !== '/postgres') return false;
    temporal.pathname = '/' + base;
    return temporal.href === process.env.CONTROL_DATABASE_URL;
}

function destino(orden, datos) {
    if (!OPERACIONES.has(orden) || process.env.PANEL_HABILITADO !== 'false'
        || !process.env.CONTROL_DATABASE_URL || !process.env.PANEL_ROL_CUSTODIA
        || process.env.TENANCY_MODE !== 'AWS_MULTI_TENANT') return null;
    const confirmar = orden === '--confirmar';
    if (!campos(datos, confirmar ? ['autorizacion', 'password', 'codigo'] : ['base', 'origen', 'titular'])) return null;
    const d = confirmar ? datos.autorizacion?.solicitud : datos;
    if (!d || !destinoValido(d) || d.origen !== process.env.PANEL_ORIGEN
        || d.origen !== 'https://panel.' + process.env.TENANT_HOST_SUFFIX) return null;
    return d;
}

async function evento(client, id, operacion, motivo, correlacion) {
    await client.query('INSERT INTO plataforma_eventos (id, operacion, destino, resultado, motivo, correlacion) ' +
        'VALUES ($1,$2,$3,$4,$5,$6)', [randomUUID(), operacion, id,
        motivo === 'custodia' ? 'aceptado' : 'rechazado', motivo, correlacion]);
}

async function ultimoBloqueo(client, id) {
    const { rows } = await client.query("SELECT id FROM plataforma_eventos WHERE destino=$1 AND operacion='bloquear' " +
        "AND resultado='aceptado' AND motivo='custodia' ORDER BY instante DESC, id DESC LIMIT 1", [id]);
    return rows[0]?.id;
}

async function comprobarRevocacion(client, id) {
    const { rows: [r] } = await client.query(
        'SELECT EXISTS(SELECT FROM plataforma_sesiones WHERE actor=$1 AND revocada_en IS NULL) AS sesiones, ' +
        'EXISTS(SELECT FROM plataforma_reservas WHERE actor=$1 AND consumido_en IS NULL AND invalidado_en IS NULL) AS reservas',
        [id]);
    if (r.sesiones || r.reservas) throw new Error('Revocación incompleta.');
}

async function bloquear(client, cuenta) {
    if (!['activa', 'reinscripcion'].includes(cuenta.estado)) return false;
    const previo = await ultimoBloqueo(client, cuenta.id);
    // El trigger existente registra el bloqueo e invalida sesiones, retos y reservas.
    await client.query("UPDATE plataforma_identidad SET estado='bloqueada', factor=NULL, ultimo_paso=NULL WHERE id=$1",
        [cuenta.id]);
    const bloqueo = await ultimoBloqueo(client, cuenta.id);
    await comprobarRevocacion(client, cuenta.id);
    const retos = await client.query('SELECT FROM plataforma_retos WHERE actor=$1 AND consumido_en IS NULL', [cuenta.id]);
    if (!bloqueo || bloqueo === previo || retos.rowCount) throw new Error('Bloqueo incompleto.');
    return true;
}

function huella(s) {
    return resumen(s.origen, 'custodia-v1', [s.base, s.titular, s.bloqueo, s.reto, s.vence, process.env.PANEL_CUSTODIA_PUBLICA]);
}

async function solicitar(client, d, bloqueo) {
    const { rows: [limite] } = await client.query(
        "SELECT count(*) FROM plataforma_eventos WHERE destino=$1 AND operacion='custodia.solicitar' " +
        "AND resultado='aceptado' AND instante > clock_timestamp() - interval '15 minutes'", [d.titular]);
    const enCurso = await client.query('SELECT FROM plataforma_retos WHERE actor=$1 AND consumido_en IS NULL ' +
        'AND expira_en > clock_timestamp()', [d.titular]);
    if (Number(limite.count) >= 3 || enCurso.rowCount) {
        await evento(client, d.titular, 'custodia.solicitar', 'limite', bloqueo);
        return false;
    }
    await client.query('UPDATE plataforma_retos SET consumido_en=clock_timestamp(), factor=NULL ' +
        'WHERE actor=$1 AND consumido_en IS NULL AND expira_en <= clock_timestamp()', [d.titular]);
    const s = { ...d, bloqueo, reto: aleatorio(), vence: Date.now() + PLAZO_MS };
    // Dominio de verificación separado. El titular permanece bloqueado durante todo el desafío.
    await client.query("INSERT INTO plataforma_retos (actor,resumen,fase,expira_en) VALUES ($1,$2,'reinscripcion',$3)",
        [d.titular, huella(s), new Date(s.vence)]);
    await evento(client, d.titular, 'custodia.solicitar', 'custodia', bloqueo);
    return s;
}

async function confirmar(client, cuenta, datos, bloqueo, clave) {
    const { autorizacion, password, codigo } = datos;
    const s = autorizacion.solicitud;
    const denegar = async motivo => {
        await evento(client, cuenta.id, 'custodia.confirmar', motivo, bloqueo);
        return false;
    };
    if (s.bloqueo !== bloqueo || !solicitudValida(s, Date.now())) return denegar('vigencia');
    // Una sola oportunidad por desafío, también si se rechazan las credenciales.
    const canje = await client.query("UPDATE plataforma_retos SET consumido_en=clock_timestamp() WHERE actor=$1 " +
        "AND resumen=$2 AND fase='reinscripcion' AND factor IS NULL AND consumido_en IS NULL " +
        'AND expira_en=$3 AND expira_en > clock_timestamp()', [cuenta.id, huella(s), new Date(s.vence)]);
    if (canje.rowCount !== 1) return denegar('vigencia');
    if (!verificar(autorizacion, clave, Date.now()) || typeof password !== 'string'
        || [...password.trim()].length < 15 || Buffer.byteLength(password) > 72 || password.includes('\0')
        || typeof codigo !== 'string' || !await bcrypt.compare(password, cuenta.password_hash)) {
        return denegar('credencial');
    }
    const factor = cifrarFactor(cuenta.id, autorizacion.semilla);
    const paso = verificarFactor(cuenta.id, factor, codigo, null, Date.now());
    if (paso === null) return denegar('credencial');
    const cambio = await client.query("UPDATE plataforma_identidad SET factor=$2, ultimo_paso=$3, estado='activa' " +
        "WHERE id=$1 AND estado='bloqueada' AND clock_timestamp() < $4::timestamptz",
        [cuenta.id, factor, paso, new Date(s.vence)]);
    if (cambio.rowCount !== 1) return denegar('vigencia');
    await client.query('UPDATE plataforma_retos SET consumido_en=clock_timestamp(), factor=NULL ' +
        'WHERE actor=$1 AND consumido_en IS NULL', [cuenta.id]);
    await client.query('INSERT INTO plataforma_reservas (actor,resumen) SELECT $1, unnest($2::text[])',
        [cuenta.id, autorizacion.reservas.map(c => resumen(s.origen, 'reserva', c))]);
    await evento(client, cuenta.id, 'custodia.confirmar', 'custodia', bloqueo);
    return true;
}

async function ejecutar(orden, datos) {
    const d = destino(orden, datos);
    if (!d || await hayConflictoPanel()) return false;
    const clave = orden === '--bloquear' ? null : publica(process.env.PANEL_CUSTODIA_PUBLICA);
    const pool = obtenerPool(process.env.CONTROL_DATABASE_URL, { max: 2 });
    return enTransaccionPostgres(pool, async client => {
        await client.query("SET LOCAL lock_timeout='3s'");
        await client.query('SET LOCAL search_path=pg_catalog,public');
        const { rows: [r] } = await client.query(
            "SELECT current_database() AS base, current_user AS rol, current_setting('is_superuser') AS administrador, " +
            "has_table_privilege(current_user,'public.plataforma_identidad','INSERT') AS mantenimiento, " +
            "to_regclass('public.schema_migrations') IS NULL AS control");
        if (r.base !== d.base || !r.control || r.rol !== process.env.PANEL_ROL_CUSTODIA) return false;
        if (esControlTemporal(r.base)) {
            if (!r.mantenimiento) return false;
        } else if (r.administrador !== 'off' || process.env.NODE_ENV !== 'production'
            || !await verificarCustodia(client)) return false;
        const { rows: [cuenta] } = await client.query('SELECT id,estado,password_hash FROM plataforma_identidad ' +
            'WHERE titular AND id=$1 FOR UPDATE', [d.titular]);
        if (!cuenta) return false;
        if (orden === '--bloquear') return bloquear(client, cuenta);
        const bloqueo = await ultimoBloqueo(client, cuenta.id);
        if (!bloqueo) return false;
        if (cuenta.estado !== 'bloqueada') {
            // La segunda confirmación puede llegar después del COMMIT de la primera.
            // Solo correlacionarla si corresponde al último bloqueo de este titular.
            if (orden === '--confirmar' && d.bloqueo === bloqueo) {
                await evento(client, cuenta.id, 'custodia.confirmar', 'vigencia', bloqueo);
            }
            return false;
        }
        await comprobarRevocacion(client, cuenta.id);
        return orden === '--solicitar' ? solicitar(client, d, bloqueo) : confirmar(client, cuenta, datos, bloqueo, clave);
    });
}

if (require.main === module) {
    const orden = process.argv[2];
    if (process.argv.length !== 3 || !OPERACIONES.has(orden)) fallo();
    else ejecutarPrivado(datos => ejecutar(orden, datos), orden === '--solicitar')
        .finally(cerrarPoolsPostgres).catch(fallo);
}

module.exports = { ejecutar };
