'use strict';

const { Client } = require('pg');
const { obtenerPool } = require('../../database/postgres');
const { listarTenantsParaMantenimiento, obtenerPoolTenant } = require('../../server/tenancy/tenant-registry');

const intervaloMs = 15 * 60_000;
const reintentoMs = 60_000;
const avisar = (motivo, tenant) => console.error(JSON.stringify({ evento: 'alerta_respaldo', motivo, tenant }));

// Una cola por negocio. Un evento durante el corte exige una nueva comprobación
// al terminar. Los eventos no desplazan la revisión periódica.
function crearCola({ ejecutar, aviso, programar = setTimeout, cancelar = clearTimeout }) {
    let pendiente = false, activa, reintento, cerrada = false;
    async function procesar(segundo) {
        while (pendiente && !cerrada) {
            pendiente = false;
            try {
                await ejecutar();
                segundo = false;
            } catch (error) {
                pendiente = false;
                if (error?.incierto) {
                    cerrada = true;
                    aviso('conciliar_subida');
                } else if (!cerrada && !segundo) {
                    aviso('reintento_programado');
                    reintento = programar(() => {
                        reintento = undefined;
                        return solicitar(true);
                    }, reintentoMs);
                } else if (!cerrada) aviso('reintento_agotado');
            }
        }
    }
    function solicitar(segundo = false) {
        if (cerrada || reintento !== undefined) return;
        pendiente = true;
        activa ??= procesar(segundo).finally(() => {
            activa = undefined;
            if (pendiente) solicitar();
        });
        return activa;
    }
    async function cerrar() {
        cerrada = true;
        if (reintento !== undefined) cancelar(reintento);
        await activa;
    }
    return { solicitar, cerrar };
}

function conexion(pool) {
    return new Client({ connectionString: pool.options.connectionString, ssl: pool.options.ssl,
        connectionTimeoutMillis: 5000, query_timeout: 10000 });
}

async function escuchar(tenant, cola, aviso) {
    const cliente = conexion(await obtenerPoolTenant(tenant));
    let perdida = false, cerrando = false;
    function desconectar() {
        if (perdida || cerrando) return;
        perdida = true;
        aviso('escucha_interrumpida');
        cola.solicitar();
    }
    cliente.on('error', desconectar);
    cliente.on('end', desconectar);
    cliente.on('notification', mensaje => {
        if (!cerrando && mensaje.channel === 'd08_turno') cola.solicitar();
    });
    async function cerrar() {
        cerrando = true;
        await cliente.end();
    }
    async function comprobar() {
        if (perdida) return false;
        const { rows: [fila] } = await cliente.query(`
            SELECT oid, datname, EXISTS (
                SELECT FROM pg_catalog.pg_trigger WHERE tgname='d08_turno' AND tgenabled='A'
                AND tgrelid=coalesce(to_regclass('operacion.cajas'), 'public.cajas'::regclass)
            ) AS eventos FROM pg_catalog.pg_database WHERE datname=current_database()
        `);
        if (fila?.oid !== tenant.base_oid || fila.datname !== tenant.database_name) return false;
        if (!fila.eventos) aviso('sin_eventos_de_turno');
        return true;
    }
    try {
        await cliente.connect();
        await cliente.query('LISTEN d08_turno');
        if (!await comprobar()) throw new Error('Destino de escucha incorrecto.');
        return { comprobar, cerrar };
    } catch (error) {
        await cerrar();
        throw error;
    }
}

// Proceso de mantenimiento optativo, independiente del panel y del servidor web.
async function iniciarVigilancia({ ejecutar, aviso = avisar, programar = setInterval, cancelar = clearInterval }) {
    const control = conexion(obtenerPool(process.env.CONTROL_DATABASE_URL));
    const negocios = new Map();
    const espera = [];
    let plazas = 2;
    let temporizador, revision, parada, resolver;
    const fin = new Promise(resolve => { resolver = resolve; });
    const detener = async item => {
        try { await item.escucha?.cerrar(); } finally { await item.cola.cerrar(); }
    };
    // El piloto admite dos copias simultáneas. No lanzar un pg_dump por cada
    // negocio del registro a la vez cuando se inicie una revisión completa.
    async function comprobarNegocio(slug, id, oid) {
        if (plazas) plazas--;
        else await new Promise(resolve => espera.push(resolve));
        try {
            if (parada) return;
            const [actual] = await listarTenantsParaMantenimiento(slug);
            if (actual?.tenant_id !== id || actual.base_oid !== oid) throw new Error('Registro modificado.');
            if (!parada) await ejecutar(actual);
        } finally {
            if (espera.length) espera.shift()();
            else plazas++;
        }
    }
    async function actualizar(tenant) {
        const { slug, tenant_id: id, base_oid: oid } = tenant;
        const alerta = motivo => aviso(motivo, slug);
        let item = negocios.get(slug);
        if (item && (item.id !== id || item.oid !== oid)) {
            await detener(item);
            negocios.delete(slug);
            item = null;
        }
        if (!item) {
            const cola = crearCola({ aviso: alerta, ejecutar: () => comprobarNegocio(slug, id, oid) });
            item = { id, oid, cola };
            negocios.set(slug, item);
        }
        // Mantener su cola (incluido un envío incierto) sin ocupar una conexión
        // de escucha ni exigir el aviso de turnos a un negocio suspendido.
        if (tenant.estado === 'suspendido') {
            await item.escucha?.cerrar();
            item.escucha = null;
            if (!parada) item.cola.solicitar();
            return;
        }
        try {
            if (!await item.escucha?.comprobar()) {
                await item.escucha?.cerrar();
                item.escucha = await escuchar(tenant, item.cola, alerta);
            }
        } catch {
            alerta('sin_escucha');
            await item.escucha?.cerrar().catch(() => {});
            item.escucha = null;
        }
        if (!parada) item.cola.solicitar();
    }
    async function revisar() {
        const lista = await listarTenantsParaMantenimiento('--all');
        if (!lista.length) aviso('inventario_vacio');
        const actuales = new Set(lista.map(t => t.slug));
        for (const [slug, item] of negocios) {
            if (actuales.has(slug)) continue;
            await detener(item);
            negocios.delete(slug);
        }
        for (const tenant of lista) {
            if (parada) break;
            await actualizar(tenant);
        }
    }
    function ronda() {
        if (parada) return;
        if (revision) return aviso('revision_atrasada');
        revision = revisar().catch(() => aviso('fallo_de_inventario')).finally(() => { revision = null; });
        return revision;
    }
    function cerrar(fallo = false) {
        parada ??= (async () => {
            cancelar(temporizador);
            await revision;
            await Promise.allSettled([...negocios.values()].map(detener));
            await control.end().catch(() => {});
            resolver({ fallo });
        })();
        return parada;
    }
    function perdido() {
        if (parada) return;
        aviso('control_desconectado');
        cerrar(true);
    }
    control.on('error', perdido);
    control.on('end', perdido);
    try {
        await control.connect();
        const { rows: [lock] } = await control.query(
            "SELECT pg_try_advisory_lock(hashtextextended('d08:actividad', 0)) AS libre");
        if (!lock.libre) throw new Error('Ya hay un vigilante de actividad.');
        temporizador = programar(ronda, intervaloMs);
        await ronda();
        return { cerrar, fin };
    } catch (error) {
        await cerrar(true);
        throw error;
    }
}

module.exports = { crearCola, iniciarVigilancia };
