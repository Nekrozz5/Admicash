const { validarFormatoFechaYYYYMMDD } = require('./fechas');
const { consultaValida, transicion } = require('./suscripciones');

const tipos = ['fijar_fecha', 'renovar', 'suspender', 'reactivar'];

function cambioValido(datos) {
    if (!datos || typeof datos !== 'object' || Array.isArray(datos)) return false;
    const { csrf, tenantId, operacionId, tipo, revisionEsperada, venceEl } = datos;
    const campos = ['csrf', 'tenantId', 'operacionId', 'tipo', 'revisionEsperada'];
    if (tipo === 'fijar_fecha') campos.push('venceEl');
    if (!tipos.includes(tipo) || Object.keys(datos).length !== campos.length
        || !campos.every(k => Object.hasOwn(datos, k))
        || !consultaValida({ csrf, tenantId }) || !consultaValida({ csrf, tenantId: operacionId })
        || !Number.isInteger(revisionEsperada) || revisionEsperada < 0 || revisionEsperada >= 2147483647) return false;
    if (tipo !== 'fijar_fecha') return true;
    if (typeof venceEl !== 'string' || venceEl.length !== 10 || venceEl < '0001-01-01' || venceEl > '9999-12-31') return false;
    try {
        return validarFormatoFechaYYYYMMDD(venceEl) === venceEl;
    } catch {
        return false;
    }
}

// El aviso y la decisión comercial son independientes, incluso sin fecha.
function resumen(actual, hoy) {
    const venceEl = actual?.venceEl ?? null;
    return {
        hoy, venceEl, vencida: venceEl !== null && hoy >= venceEl,
        suspendida: actual?.suspendida ?? false, revision: actual?.revision ?? 0
    };
}

// Una revisión superada requiere releer. Solo el último cambio idéntico
// recupera la respuesta, sin volver a calcular el mes al cambiar de día.
function resolverCambio(actual, datos, hoy) {
    const { tipo, operacionId, revisionEsperada } = datos;
    if (actual?.operacionId === operacionId) {
        if (actual.revision !== revisionEsperada + 1 || actual.tipo !== tipo
            || (tipo === 'fijar_fecha' && actual.venceEl !== datos.venceEl)) return null;
        return { repetida: true, estado: actual };
    }
    if ((actual?.revision ?? 0) !== revisionEsperada) return null;
    let { venceEl = null, diaAncla = null, suspendida = false } = actual ?? {};
    if (tipo === 'fijar_fecha') {
        venceEl = datos.venceEl;
        diaAncla = Number(venceEl.slice(-2));
    } else if (tipo === 'renovar') {
        // Reusar solo el cálculo de mes civil y ancla. Pasado el corte
        // se comienza desde hoy, sin exigir una reactivación.
        const continuar = venceEl !== null && venceEl >= hoy;
        const mes = transicion(continuar ? { venceEl, diaAncla, efectivaDesde: hoy } : null,
            { tipo: continuar ? 'renovar' : 'alta', efectivaDesde: hoy }, hoy);
        if (!mes) return null;
        ({ venceEl, diaAncla } = mes);
    } else if (tipo === 'suspender' || tipo === 'reactivar') {
        if (suspendida === (tipo === 'suspender')) return null;
        suspendida = tipo === 'suspender';
    } else return null;
    return { repetida: false, estado: {
        revision: revisionEsperada + 1, tipo, operacionId, venceEl, diaAncla, suspendida
    } };
}

module.exports = { consultaValida, cambioValido, resumen, resolverCambio };
