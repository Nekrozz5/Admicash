'use server';

import plataforma from '../repositories/plataforma.repo.js';
import { consultarVigenciaManualAction, cambiarVigenciaManualAction } from './vigencia-manual.actions.js';

function vigenciaVerificada(res, tenantId) {
    if (!res?.ok || res.data?.tenantId !== tenantId) return null;
    const { estadoTecnico, suspendida, venceEl, vencida, revision } = res.data;
    if (typeof suspendida !== 'boolean' || !Number.isInteger(revision)
        || (venceEl !== null && !/^\d{4}-\d{2}-\d{2}$/.test(venceEl))) return null;
    return { tenantId, estadoTecnico, suspendida, venceEl, vencida, revision };
}

export async function consultarPanelTitularAction(datos) {
    const acceso = await plataforma.consultarPanel(datos);
    if (!acceso.ok) return acceso;
    const { negocios, puedeLeer, puedeGestionar } = acceso.data;
    const filas = await Promise.all(negocios.map(async negocio => {
        const { tenantId, slug } = negocio;
        if (!tenantId) return { ...negocio, vigencia: null, web: null };
        const [lectura, web] = await Promise.all([
            puedeLeer ? consultarVigenciaManualAction({ tenantId, csrf: datos.csrf }) : null,
            plataforma.comprobarWebNegocio(slug)
        ]);
        if (lectura?.status === 401 || lectura?.status === 403) return lectura;
        const vigencia = vigenciaVerificada(lectura, tenantId);
        return { ...negocio, estadoTecnico: vigencia?.estadoTecnico ?? negocio.estadoTecnico, vigencia, web };
    }));
    const rechazo = filas.find(fila => fila.ok === false);
    return rechazo ?? { ok: true, status: 200, data: { negocios: filas, puedeLeer, puedeGestionar } };
}

export async function cambiarVigenciaTitularAction(datos) {
    const acceso = await plataforma.consultarPanel({ csrf: datos?.csrf });
    if (!acceso.ok) return acceso;
    if (!acceso.data.puedeGestionar || !datos?.tenantId ||
        !acceso.data.negocios.some(n => n.tenantId === datos.tenantId)) {
        return { ok: false, status: 403, error: 'Solicitud no permitida.' };
    }
    // El contrato de vigencia vuelve a autorizar y valida la revisión en la escritura.
    const respuesta = await cambiarVigenciaManualAction(datos);
    if (!respuesta.ok) return respuesta;
    const data = vigenciaVerificada(respuesta, datos.tenantId);
    return data ? { ok: true, status: 200, data } : { ok: false, status: 503 };
}

export async function listarAuditoriaPlataforma() {
    return { ok: false, status: 403, error: 'Solicitud no permitida.' };
}
