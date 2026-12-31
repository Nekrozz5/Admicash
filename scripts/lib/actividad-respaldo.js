'use strict';

const { createHash } = require('node:crypto');
const { constants } = require('node:fs');
const { lstat, open, rename, unlink, writeFile } = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { join } = require('node:path');
const { estructuraYSecuencias } = require('../recovery-snapshot');
const { leerSenal } = require('./senal-respaldo');

const huella = datos => createHash('sha256').update(JSON.stringify(datos)).digest('hex');
// Renovar antes de los 90 días de retención del piloto, incluso si no se volvió a abrir.
const renovacionMs = 89 * 86_400_000;

async function leerMarca(archivo) {
    try {
        const descriptor = await open(archivo, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            const datos = await descriptor.stat();
            if (!datos.isFile() || datos.size > 512 || (datos.mode & 0o077) !== 0) return null;
            return JSON.parse(await descriptor.readFile('utf8'));
        } finally {
            await descriptor.close();
        }
    } catch {
        // Una marca ausente o ilegible obliga a crear una copia.
        return null;
    }
}

// La marca privada sirve solo para evitar duplicados. No acredita que el objeto
// siga disponible, no renueva el RPO y no se entrega al supervisor como un corte.
function crearSeguimiento({ tenant, bucket, region, directorio }) {
    const identidad = huella([bucket, region, tenant.tenant_id, tenant.slug, tenant.database_name, tenant.base_oid]);
    const archivo = join(directorio, '.actividad-' + identidad + '.json');
    const pendiente = join(directorio, '.envio-' + identidad + '.json');
    let contenido, rapida, marca, estructura;

    async function exigirConciliado() {
        try {
            await lstat(pendiente);
        } catch (error) {
            if (error.code === 'ENOENT') return;
            throw error;
        }
        throw Object.assign(new Error('Se requiere conciliar la subida anterior.'), { incierto: true });
    }

    async function sincronizar() {
        const dir = await open(directorio, 'r');
        try { await dir.sync(); } finally { await dir.close(); }
    }

    // La ausencia de acuse no permite decidir si se creó una versión. Mantener
    // la referencia hasta conciliar, incluso si se reinicia el proceso.
    async function antesDeEnviar(ejecucion, corte, checksum) {
        const datos = await lstat(directorio);
        if (!datos.isDirectory() || (datos.mode & 0o077) !== 0) throw new Error('Se requiere un directorio privado.');
        await writeFile(pendiente, JSON.stringify({ ejecucion, corte, checksum }),
            { mode: 0o600, flag: 'wx', flush: true });
        await sincronizar();
    }

    async function completarEnvio() {
        await unlink(pendiente);
        await sincronizar();
    }

    function comprobacion(fecha, { corte, objeto, datos, revision }) {
        return huella([identidad, tenant.estado, tenant.generacion_acceso, tenant.schema_version,
            datos, revision, fecha, corte, objeto]);
    }

    async function sinActividad(cliente, corte) {
        contenido = rapida = marca = estructura = null;
        if (!['activo', 'suspendido'].includes(tenant.estado) || tenant.schema_version !== 30) return false;
        const datos = await lstat(directorio);
        if (!datos.isDirectory() || (datos.mode & 0o077) !== 0) {
            console.warn('El directorio de respaldos debe ser privado para omitir copias sin cambios.');
            return false;
        }
        // El suspendido no opera turnos. Cotejar siempre su inventario completo.
        // La huella incluye el estado y fuerza una copia al suspender o reactivar.
        const revisiones = tenant.estado === 'activo' && await leerSenal(cliente);
        estructura = huella(await estructuraYSecuencias(cliente));
        if (revisiones) rapida = huella([estructura, revisiones]);
        const previa = await leerMarca(archivo);
        const fecha = tenant.ultimo_backup_exitoso;
        if (!(fecha instanceof Date) || !Number.isSafeInteger(previa?.corte) ||
            ![previa.objeto, previa.datos].every(v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v))) return false;
        const ahora = Date.parse(corte);
        if (!(previa.corte <= fecha.getTime() && fecha.getTime() <= ahora &&
            ahora - previa.corte < renovacionMs && previa.huella === comprobacion(fecha, previa))) return false;
        marca = previa;
        return rapida !== null && marca.revision === rapida;
    }

    async function sinCambios(cliente, metadata, inventario) {
        if (metadata.version !== 'v30') return false;
        if (inventario === undefined) {
            await sinActividad(cliente, metadata.corte);
            inventario = metadata.inventario;
        }
        if (!estructura) return false;
        contenido = huella([metadata.version, metadata.tablas, inventario, estructura]);
        if (marca?.datos !== contenido) return false;
        if (marca.revision !== rapida) {
            // Un UPDATE sin efecto solo renueva el indicador, nunca la fecha de la copia.
            await guardar(tenant.ultimo_backup_exitoso, marca.corte, marca.objeto);
        }
        return true;
    }

    // Solo se invoca tras confirmar la versión y el SHA-256 y actualizar control.
    async function confirmar(fecha, copia) {
        if (!contenido) return;
        await guardar(fecha, Date.parse(copia.corte), huella([copia.key, copia.versionId]));
    }

    async function guardar(fecha, corte, objeto) {
        const marca = { corte, objeto, datos: contenido, revision: rapida };
        marca.huella = comprobacion(fecha, marca);
        const origen = join(directorio, '.marca-' + randomUUID() + '.tmp');
        await writeFile(origen, JSON.stringify(marca), { mode: 0o600, flag: 'wx', flush: true });
        try {
            await rename(origen, archivo);
        } catch (error) {
            await unlink(origen);
            throw error;
        }
    }

    return { sinActividad, sinCambios, confirmar, exigirConciliado, antesDeEnviar, completarEnvio };
}

module.exports = { crearSeguimiento };
