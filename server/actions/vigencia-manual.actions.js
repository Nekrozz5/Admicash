'use server';

import vigencia from '../repositories/vigencia-manual.repo.js';

export async function consultarVigenciaManualAction(datos) {
    return vigencia.consultarVigenciaManual(datos);
}

export async function cambiarVigenciaManualAction(datos) {
    return vigencia.cambiarVigenciaManual(datos);
}
