// Prearranque del panel por ventanas. El proceso padre conserva el panel apagado.
// El adaptador controla la entrada y la web. Este módulo no instala ni migra nada.
'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');

const maximo = 30 * 60;
const margenPanel = 120;
const margenRespaldo = 60;
const rol = 'admicash_panel_web';
const base = 'control_plane';
const rechazo = () => new Error('Arranque del panel denegado.');
function exigir(ok) {
    if (!ok) throw rechazo();
}

// Segundos Unix. Preparar fija el origen una vez, antes de la conexión a
// control. Ni el tiempo de arranque ni una lectura posterior suman tiempo.
function plazosApertura(inicio, autorizado) {
    exigir(Number.isSafeInteger(inicio) && inicio > 0 && Number.isSafeInteger(inicio + maximo));
    exigir(autorizado === undefined || Number.isSafeInteger(autorizado));
    const limite = Math.min(inicio + maximo, autorizado ?? Infinity);
    exigir(limite - inicio > margenPanel);
    return { inicio, vence: limite - margenPanel, respaldo: limite - margenRespaldo, limite };
}

// La referencia de claves y los UUID proceden del inventario aprobado fuera
// del control. Nunca se deducen de las filas que se están comprobando.
function validar({ contrato, claves, url, ca, vence }) {
    exigir(process.env.PANEL_HABILITADO === 'false' && Number.isSafeInteger(vence));
    const restante = vence * 1000 - Date.now();
    exigir(restante > 0 && restante <= (maximo - margenPanel) * 1000);
    const local = process.env.NODE_ENV === 'test' && process.env.POS_PANEL_CLUSTER_EFIMERO === '/lab/db';
    exigir(local ? contrato.host === 'control.admicash.test' : process.env.NODE_ENV === 'production'
        && /^[a-z0-9-]+\.[a-z0-9]+\.us-east-2\.rds\.amazonaws\.com$/.test(contrato.host));
    const origen = local ? 'https://panel.admicash.test' : 'https://panel.admicash.com';
    const destino = new URL(url);
    exigir(destino.protocol === 'postgresql:' && destino.hostname === contrato.host && destino.username === rol
        && destino.password && destino.pathname === '/' + base && (!destino.port || destino.port === '5432')
        && !destino.search && !destino.hash && typeof ca === 'string' && ca.startsWith('/'));
    const ids = [contrato.titular, contrato.cafeteria, contrato.tresaromas, contrato.archivo];
    exigir(new Set(ids).size === 4 && ids.every(id => typeof id === 'string' &&
        /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)));
    const { clavesPlataforma } = require('../../server/lib/secretos');
    const { sesion, factor } = clavesPlataforma(claves);
    exigir(createHash('sha256').update(sesion).update(factor).digest('hex') === contrato.huella);
    const clave = decodeURIComponent(destino.password);
    exigir(!clave.includes('\0') && clave !== claves.PANEL_SESSION_KEY && clave !== claves.PANEL_TOTP_KEY_V1);
    // Reconstruir la conexión sin parámetros que puedan anular TLS o cambiar de servidor.
    const conexion = 'postgresql://' + rol + ':' + encodeURIComponent(clave) + '@' + contrato.host + ':5432/' + base;
    return {
        ids, restante, conexion, local,
        web: {
            NODE_ENV: local ? 'test' : 'production', TENANCY_MODE: 'AWS_MULTI_TENANT',
            ...(local && { POS_PANEL_CLUSTER_EFIMERO: '/lab/db' }),
            TENANT_HOST_SUFFIX: new URL(origen).hostname.slice('panel.'.length), TRUST_PROXY: 'true',
            PANEL_ORIGEN: origen, PANEL_HABILITADO: 'true', PANEL_PROXY_SECRET: randomBytes(32).toString('hex'),
            SESSION_SECRET: randomBytes(32).toString('hex'), PANEL_SESSION_KEY: claves.PANEL_SESSION_KEY,
            PANEL_TOTP_KEY_V1: claves.PANEL_TOTP_KEY_V1, CONTROL_DATABASE_URL: conexion,
            PG_SSL: 'true', PG_SSL_CA: ca, REPORTE_DIARIO_MODO: 'off', AWS_EC2_METADATA_DISABLED: 'true'
        }
    };
}

// Solo tras cerrar la web y en la misma conexión exclusiva. Si la conexión
// se perdió, la comprobación de sesiones y retos sigue bloqueando la reapertura.
async function revocarIngreso(cliente, titular) {
    await cliente.query({
        text: `WITH sesiones AS (
            UPDATE public.plataforma_sesiones SET revocada_en = clock_timestamp()
            WHERE actor = $1 AND revocada_en IS NULL AND mfa_en > statement_timestamp() - interval '30 minutes'
        )
        UPDATE public.plataforma_retos SET consumido_en = clock_timestamp(), factor = NULL
        WHERE actor = $1 AND fase = 'ingreso' AND consumido_en IS NULL AND expira_en > statement_timestamp()`,
        values: [titular], query_timeout: 5000
    });
}

async function comprobar(cliente, ids, local) {
    // El bloqueo es de sesión. Se mantiene sin dejar una transacción abierta.
    const { rows: [estado] } = await cliente.query(`
        SELECT current_database() = 'control_plane' AND current_user = 'admicash_panel_web'
            AND session_user = current_user AND ssl AND NOT pg_is_in_recovery() AS destino,
            pg_try_advisory_lock(hashtextextended('admicash:panel:ventana', 0)) AS exclusiva
        FROM pg_catalog.pg_stat_ssl WHERE pid = pg_backend_pid()`);
    exigir(estado?.destino && estado.exclusiva);
    // Una sola instantánea. Ninguna escritura para corregir una anomalía al arrancar.
    const { rows: [c] } = await cliente.query(`
        SELECT count(*) = 3
            AND bool_and(registro_oid IS NOT DISTINCT FROM 'public.control_tenants'::regclass::oid)
            AND count(*) FILTER (WHERE slug = 'cafeteria' AND tenant_id = $2
                AND estado = 'activo' AND schema_version = 30) = 1
            AND count(*) FILTER (WHERE slug = 'tresaromas' AND tenant_id = $3
                AND estado = 'activo' AND schema_version = 30) = 1
            AND count(*) FILTER (WHERE slug = 'verificacion-rds' AND tenant_id = $4
                AND estado = 'archivado' AND schema_version = 11) = 1 AS directorio,
            (SELECT count(*) = 1 AND bool_and(titular AND id = $1 AND estado = 'activa'
                AND factor LIKE 'v1.%' AND ultimo_paso IS NOT NULL
                AND permisos @> ARRAY['sesion','cerrar','negocios.leer']
                AND permisos @> $5::text[]
                AND permisos <@ (ARRAY['sesion','cerrar','cerrar_todas','cambiar_password','negocios.leer'] || $5::text[]))
                FROM public.plataforma_identidad) AS identidad,
            (SELECT count(*) BETWEEN 1 AND 8 FROM public.plataforma_reservas
                WHERE actor = $1 AND consumido_en IS NULL AND invalidado_en IS NULL) AS recuperable,
            NOT EXISTS (SELECT FROM public.plataforma_sesiones
                WHERE revocada_en IS NULL AND mfa_en > statement_timestamp() - interval '30 minutes')
            AND NOT EXISTS (SELECT FROM public.plataforma_retos
                WHERE consumido_en IS NULL AND expira_en > statement_timestamp()) AS limpia
        FROM public.control_tenants`, [...ids, local ? ['vigencia.leer', 'vigencia.gestionar'] : []]);
    exigir(c.directorio && c.identidad && c.recuperable && c.limpia);
}

// El adaptador debe cerrar también un arranque parcial, observar la señal de
// aborto y comprobar vigente() antes de admitir tráfico. No se reinicia solo.
async function abrirVentana(datos, adaptador) {
    const inicio = performance.now();
    let pool, cliente, reloj, latido, salida, titular;
    const corte = new AbortController();
    let terminar;
    const fin = new Promise(resolve => { terminar = resolve; });
    async function apagar(motivo) {
        clearTimeout(reloj);
        clearInterval(latido);
        corte.abort();
        try {
            if (titular) {
                await adaptador.cerrar();
                await revocarIngreso(cliente, titular);
            }
        } catch { motivo = 'fallo'; }
        try {
            cliente?.release(true);
            await pool?.end();
        } catch { motivo = 'fallo'; }
        terminar(motivo);
        return motivo;
    }
    function cerrar(motivo = 'manual') {
        return salida ??= Promise.resolve().then(() => apagar(motivo));
    }
    try {
        const { vence } = datos;
        const { ids, restante, conexion, web, local } = validar(datos);
        const limite = inicio + restante;
        let ultimaRespuesta;
        const expirada = () => performance.now() >= limite || Date.now() >= vence * 1000;
        const vigente = () => !salida && !expirada() && performance.now() - ultimaRespuesta < 10000;
        exigir(typeof adaptador?.abrir === 'function' && typeof adaptador.cerrar === 'function');
        const { Pool } = require('pg');
        const { verificarRol } = require('../../scripts/rol-panel');
        pool = new Pool({
            connectionString: conexion, max: 1, connectionTimeoutMillis: 5000, statement_timeout: 5000,
            ssl: { rejectUnauthorized: true, ca: readFileSync(web.PG_SSL_CA, 'utf8') }
        });
        pool.on('error', () => cerrar('fallo'));
        await verificarRol(pool, base, { vigenciaManual: local });
        cliente = await pool.connect();
        cliente.on('error', () => cerrar('fallo'));
        cliente.on('end', () => cerrar('fallo'));
        await comprobar(cliente, ids, local);
        ultimaRespuesta = performance.now();
        exigir(vigente());
        reloj = setTimeout(() => cerrar('vencimiento'), Math.max(0, limite - performance.now()));
        // Un socket sin respuesta puede tardar mucho en emitir "end".
        // Verificamos la misma conexión que conserva el bloqueo, sin reconectar.
        latido = setInterval(async () => {
            if (!vigente()) return cerrar(expirada() ? 'vencimiento' : 'fallo');
            try {
                await cliente.query({ text: 'SELECT 1', query_timeout: 3000 });
                ultimaRespuesta = performance.now();
            } catch { cerrar('fallo'); }
        }, 5000);
        titular = ids[0];
        // Un arranque bloqueado tampoco debe impedir que termine la ventana.
        await Promise.race([adaptador.abrir({
            web, vence, vigente, signal: corte.signal, fallar: () => cerrar(expirada() ? 'vencimiento' : 'fallo')
        }), fin]);
        exigir(vigente());
        return { cerrar: () => cerrar(), fin, vigente };
    } catch {
        await cerrar('fallo');
        throw rechazo();
    }
}

module.exports = { abrirVentana, plazosApertura };
