const { randomUUID } = require('node:crypto');
const { obtenerPool, enTransaccionPostgres } = require('../../database/postgres');
const { exigirContextoTenant, obtenerContextoTenantActual } = require('../tenancy/tenant-context');
const { consultarConSesionPlataforma } = require('./identidad-plataforma.repo');
const { registrarRechazoEntrada } = require('./auditoria-plataforma.repo');
const { REGISTRO_INTEGRO, exigirRegistro } = require('./plataforma.repo');
const reglas = require('../domain/vigencia-manual');
const planes = require('./planes.repo');

const fallo = (status, error) => ({ ok: false, status, error });
const conflicto = () => fallo(409, 'Cambio incompatible. Vuelve a consultar la vigencia.');
const indisponible = () => fallo(503, 'No se pudo verificar la vigencia.');
const ventanaLocal = () => process.env.POS_PANEL_CLUSTER_EFIMERO === '/lab/db';
const ensayo = () => process.env.NODE_ENV === 'test' && (ventanaLocal() || !!process.env.POSTGRES_TEST_URL);

async function instalada(client) {
    const { rows: [r] } = await client.query(`
        SELECT current_database() AS base, to_regclass('public.plataforma_vigencia_manual') IS NOT NULL AS tabla,
            row_security_active(to_regclass('public.plataforma_vigencia_manual')) AS filtrada,
            to_regclass('public.plataforma_asignaciones') IS NOT NULL AS planes,
            EXISTS (SELECT FROM pg_catalog.pg_index WHERE indisvalid AND indisunique
                AND indrelid = to_regclass('public.plataforma_eventos')
                AND indexrelid = to_regclass('public.vigencia_operacion_unica')) AS indice
    `);
    if (!ventanaLocal() && !r.tabla && !r.indice) return false;
    if (!r.tabla || !r.indice || r.filtrada || r.planes
        || !(ventanaLocal() ? r.base === 'control_plane' : /^pos_f3_[a-f0-9]{20}_\d+$/.test(r.base))) {
        throw new Error('Control de ensayo incompatible.');
    }
    return true;
}

// Serializar únicamente contra aperturas del mismo negocio, sin FOR UPDATE
// sobre el directorio. La identidad ya serializa las solicitudes del titular.
async function bloquear(client, tenantId, lectura) {
    const funcion = lectura ? 'pg_advisory_xact_lock_shared' : 'pg_advisory_xact_lock';
    await client.query(`SELECT ${funcion}(hashtextextended('vigencia:' || $1::uuid::text, 0))`, [tenantId]);
}

async function leer(client, tenantId) {
    const { rows: [r] } = await client.query(`
        SELECT registro.integro, t.estado AS "estadoTecnico", v.revision, v.tipo,
            v.operacion_id AS "operacionId", v.dia_ancla AS "diaAncla", v.suspendida,
            to_char(v.vence_el, 'YYYY-MM-DD') AS "venceEl",
            to_char(statement_timestamp() AT TIME ZONE 'America/La_Paz', 'YYYY-MM-DD') AS hoy
        FROM (SELECT ${REGISTRO_INTEGRO} AS integro) registro
        LEFT JOIN public.control_tenants t ON registro.integro AND t.tenant_id = $1
        LEFT JOIN public.plataforma_vigencia_manual v ON v.tenant_id = t.tenant_id
    `, [tenantId]);
    exigirRegistro(r);
    return r;
}

async function guardar(client, tenantId, cambio) {
    const { revision, operacionId, tipo, venceEl, diaAncla, suspendida } = cambio;
    const { rowCount } = await client.query(`
        INSERT INTO public.plataforma_vigencia_manual AS v
            (tenant_id, revision, operacion_id, tipo, vence_el, dia_ancla, suspendida)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (tenant_id) DO UPDATE SET revision = excluded.revision, operacion_id = excluded.operacion_id,
            tipo = excluded.tipo, vence_el = excluded.vence_el, dia_ancla = excluded.dia_ancla, suspendida = excluded.suspendida
        WHERE v.revision = excluded.revision - 1
    `, [tenantId, revision, operacionId, tipo, venceEl, diaAncla, suspendida]);
    if (rowCount !== 1) throw new Error('Revisión incompatible.');
}

// La clave de un cambio aceptado se reserva en el registro inmutable. No
// hace falta SELECT ni RETURNING sobre los eventos del titular.
async function registrar(client, actor, evento, destino, motivo, aceptado) {
    const { rowCount } = await client.query(`
        INSERT INTO public.plataforma_eventos (id, actor, operacion, destino, resultado, motivo, correlacion)
        VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING
    `, [randomUUID(), actor.id, evento.operacion, destino, aceptado ? 'aceptado' : 'rechazado', motivo, evento.correlacion]);
    return rowCount === 1;
}

async function resolver(client, actor, evento, datos, escritura) {
    const valido = escritura ? reglas.cambioValido(datos) : reglas.consultaValida(datos);
    const tenantId = valido ? datos.tenantId : null;
    if (valido && escritura) {
        evento.operacion = 'vigencia.' + datos.tipo;
        evento.correlacion = datos.operacionId;
    }
    async function terminar(resultado, motivo) {
        if (!await registrar(client, actor, evento, tenantId, motivo, resultado.ok)) throw new Error('Registro fallido.');
        return resultado;
    }
    if (!actor.tienePermiso('vigencia.leer') || (escritura && !actor.tienePermiso('vigencia.gestionar'))) {
        return terminar(fallo(403, 'Permiso de vigencia requerido.'), 'permiso');
    }
    if (!valido) return terminar(fallo(400, 'Parámetros de vigencia no válidos.'), 'entrada');
    if (!ensayo() || !await instalada(client)) return terminar(indisponible(), 'servicio');
    if (escritura) await bloquear(client, tenantId, false);
    const fila = await leer(client, tenantId);
    const { estadoTecnico, hoy } = fila;
    if (!estadoTecnico) return terminar(fallo(404, 'Negocio no encontrado.'), 'entrada');
    const exito = estado => ({ ok: true, status: 200, data: { tenantId, estadoTecnico, ...reglas.resumen(estado, hoy) } });
    if (!escritura) return terminar(exito(fila), 'ok');
    const cambio = reglas.resolverCambio(fila.revision ? fila : null, datos, hoy);
    if (!cambio) return terminar(conflicto(), 'conflicto');
    if (cambio.repetida) return terminar(exito(fila), 'reintento');
    if (!await registrar(client, actor, evento, tenantId, 'ok', true)) return terminar(conflicto(), 'conflicto');
    await guardar(client, tenantId, cambio.estado);
    return exito(cambio.estado);
}

async function ejecutar(datos, escritura) {
    const evento = { operacion: escritura ? 'vigencia.gestionar' : 'vigencia.leer', correlacion: randomUUID() };
    try {
        if (obtenerContextoTenantActual()) {
            registrarRechazoEntrada(evento, 'entrada');
            return fallo(403, 'Solicitud no permitida.');
        }
        const { headers } = require('next/headers');
        const request = { method: 'POST', headers: await headers() };
        const sesion = await consultarConSesionPlataforma(request, 'negocios.leer',
            (client, actor) => resolver(client, actor, evento, datos, escritura), datos?.csrf);
        return sesion.ok ? sesion.data : sesion;
    } catch {
        registrarRechazoEntrada(evento, 'servicio');
        return indisponible();
    }
}

// El POS no usa una sesión central ni consulta fechas. Mantener el bloqueo
// compartido hasta que abrirCaja haya terminado en la base del negocio.
async function conAperturaLocal(abrir) {
    const { tenantId } = exigirContextoTenant();
    if (ensayo()) {
        let iniciada = false;
        try {
            const pool = obtenerPool(process.env.CONTROL_DATABASE_URL, { max: 5 });
            if (await instalada(pool)) return await enTransaccionPostgres(pool, async client => {
                await bloquear(client, tenantId, true);
                const { rows: [fila] } = await client.query(`
                    SELECT t.estado, v.suspendida FROM public.control_tenants t
                    LEFT JOIN public.plataforma_vigencia_manual v USING (tenant_id)
                    WHERE t.tenant_id = $1 AND t.registro_oid = 'public.control_tenants'::regclass::oid
                `, [tenantId]);
                if (!fila) throw new Error('Negocio sin verificar.');
                if (fila.estado !== 'activo' || fila.suspendida) {
                    throw Object.assign(new Error('El negocio no permite abrir un turno nuevo.'), { status: 403 });
                }
                iniciada = true;
                return abrir();
            });
        } catch (error) {
            if (iniciada || error.status === 403) throw error;
            throw Object.assign(new Error('No se pudo verificar la vigencia.'), { status: 503 });
        }
    }
    await planes.exigirAperturaLocal();
    return abrir();
}

module.exports = {
    consultarVigenciaManual: datos => ejecutar(datos, false),
    cambiarVigenciaManual: datos => ejecutar(datos, true),
    conAperturaLocal
};
