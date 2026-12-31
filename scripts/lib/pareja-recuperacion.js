'use strict';

// La selección es de mantenimiento. Ninguna clave de S3 ni --probe elige
// un negocio al margen de la configuración de la tarea.
function validarPiloto(slug) {
    if (typeof slug !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug) ||
        ['cafeteria', 'cafeteria-local-20261216', 'tresaromas', 'verificacion-rds', 'panel', 'demo'].includes(slug)) {
        throw new Error('RESTORE_PILOT_SLUG requiere el alias independiente del piloto.');
    }
    return slug;
}

module.exports = { validarPiloto };
