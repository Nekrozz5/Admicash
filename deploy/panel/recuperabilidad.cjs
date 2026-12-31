// El RPO de desarrollo se evalúa sin autorizar cambios en el destino.
'use strict';
const { readFileSync } = require('node:fs');
const { objetivos } = require('../../scripts/lib/objetivos-recuperacion');

function instante(texto) {
    if (typeof texto !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(texto)) return NaN;
    const ms = Date.parse(texto);
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === texto.slice(0, 19) ? ms : NaN;
}

function medir(instancias, ahora = Date.now(), rpoMinutos) {
    const limiteSegundos = objetivos(rpoMinutos).limiteMs / 1000;
    const sinDato = { resultado: 'sin_medida', limiteSegundos };
    if (!Array.isArray(instancias) || instancias.length !== 1) return sinDato;
    const base = instancias[0];
    if (base?.id !== 'programa-cajas-dev-db' || base.estado !== 'available'
        || !Number.isInteger(base.dias) || base.dias < 1) return sinDato;
    const punto = instante(base.punto);
    if (!Number.isSafeInteger(ahora) || !Number.isFinite(punto) || punto > ahora) return sinDato;
    const edadSegundos = (ahora - punto) / 1000;
    return {
        resultado: edadSegundos > limiteSegundos ? 'fuera_de_objetivo' : 'muestra_en_objetivo',
        observado: new Date(ahora).toISOString(), edadSegundos, limiteSegundos
    };
}

// Evitar que Date.parse trunque una fracción y oculte un exceso en el límite.
function instanteSerie(valor) {
    return typeof valor === 'string' && /\.\d{4}/.test(valor) ? NaN : instante(valor);
}

function puntoDeLectura(lectura, observado, limiteMs) {
    if (Object.hasOwn(lectura, 'instancias')) {
        if (Object.keys(lectura).length !== 2) return NaN;
        const medida = medir(lectura.instancias, observado);
        if (medida.resultado === 'sin_medida') return NaN;
        return instanteSerie(lectura.instancias[0].punto);
    }
    // También aceptar exactamente la salida agregada de «panel recuperabilidad».
    const { edadSegundos, limiteSegundos, resultado } = lectura;
    if (!Number.isFinite(edadSegundos)) return NaN;
    const ms = Math.round(edadSegundos * 1000);
    if (Object.keys(lectura).length !== 4 || limiteSegundos !== limiteMs / 1000 ||
        !Number.isSafeInteger(ms) || ms < 0 || ms / 1000 !== edadSegundos ||
        resultado !== (ms > limiteMs ? 'fuera_de_objetivo' : 'muestra_en_objetivo')) return NaN;
    return observado - ms;
}

// Un punto nuevo solo cuenta desde que se observó. El hueco previo no prueba
// una pérdida de datos, pero impide dar por cubierto ese tramo.
function evaluarSerie(datos) {
    const { apertura, cierre, muestras } = datos ?? {};
    const inicio = instanteSerie(apertura), fin = instanteSerie(cierre);
    const { limiteMs } = objetivos();
    const invalida = { resultado: 'sin_medida', autoriza_operar: false };
    if (!(inicio < fin) || !Array.isArray(muestras)) return invalida;

    const ahora = Date.now();
    let anterior, lecturaInicial = false, lecturaFinal = false;
    let mayorEdadHastaRelevoMs = 0, mayorHuecoMs = 0, fueraDeObjetivo = 0;
    for (const lectura of muestras) {
        const observado = instanteSerie(lectura?.observado);
        if (!Number.isFinite(observado) || observado > ahora) return invalida;
        const punto = puntoDeLectura(lectura, observado, limiteMs);
        if (!Number.isSafeInteger(punto) ||
            (anterior && (observado <= anterior.observado || punto < anterior.punto))) return invalida;
        if (observado <= inicio) lecturaInicial = true;
        if (observado >= fin) lecturaFinal = true;
        if (observado >= inicio && observado <= fin && observado - punto > limiteMs) fueraDeObjetivo++;
        if (anterior && observado > inicio && anterior.observado < fin) {
            const hasta = Math.min(fin, observado);
            const desde = Math.max(inicio, anterior.observado);
            mayorEdadHastaRelevoMs = Math.max(mayorEdadHastaRelevoMs, hasta - anterior.punto);
            mayorHuecoMs = Math.max(mayorHuecoMs, hasta - Math.max(desde, anterior.punto + limiteMs));
        }
        anterior = { observado, punto };
    }
    const completa = lecturaInicial && lecturaFinal && mayorHuecoMs === 0;
    return {
        resultado: fueraDeObjetivo ? 'fuera_de_objetivo' : completa ? 'serie_en_objetivo' : 'sin_cobertura',
        autoriza_operar: false, muestras: muestras.length, limiteMs, lecturaInicial, lecturaFinal,
        fueraDeObjetivo, mayorEdadHastaRelevoMs, mayorHuecoMs
    };
}

// El día civil del piloto abarca de 00:00 a 00:00 en La Paz (UTC−04).
// Un negocio cerrado no acorta la vigilancia de la instancia compartida.
function evaluarJornada(datos) {
    const { dia, muestras } = datos ?? {};
    const invalida = { resultado: 'sin_medida', autoriza_operar: false };
    if (typeof dia !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(dia) ||
        Object.keys(datos).length !== 2 || !Array.isArray(muestras)) return invalida;
    const inicio = instante(dia + 'T04:00:00Z');
    if (!Number.isFinite(inicio)) return invalida;
    const apertura = new Date(inicio).toISOString();
    const cierre = new Date(inicio + 86_400_000).toISOString();
    return { ...evaluarSerie({ apertura, cierre, muestras }), apertura, cierre };
}

// Solo compara instantes ya cotejados por mantenimiento. No prueba integridad,
// no cambia conexiones y nunca hace pasar un cierre de emergencia por un éxito.
function proponer(datos) {
    const rechazo = { resultado: 'sin_propuesta', autoriza_operar: false };
    const { negocio, incidente, reciente, cierre } = datos ?? {};
    const fin = instante(incidente);
    if (!Number.isFinite(fin) || typeof negocio !== 'string' || !negocio.trim()) return rechazo;
    const valido = p => p?.negocio === negocio && instante(p.corte) <= fin;
    let punto, resultado;
    if (reciente !== null) {
        if (!valido(reciente)) return rechazo;
        punto = instante(reciente.corte);
        resultado = fin - punto <= objetivos().limiteMs ? 'punto_reciente' : 'punto_fuera_de_objetivo';
    } else {
        if (!valido(cierre)) return rechazo;
        punto = instante(cierre.corte);
        const dia = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' });
        if (dia.format(punto) !== dia.format(fin - 86_400_000)) return rechazo;
        resultado = 'cierre_de_emergencia';
    }
    return { resultado, corte: new Date(punto).toISOString(), edadSegundos: (fin - punto) / 1000,
        autoriza_operar: false };
}

if (require.main === module) {
    let bases;
    try { bases = JSON.parse(readFileSync(0, 'utf8')); }
    catch { bases = null; }
    const modo = process.argv[2];
    const muestra = process.argv.length > 3 ? medir(null) :
        modo === '--jornada' ? evaluarJornada(bases) :
        modo === '--serie' ? evaluarSerie(bases) :
        modo === '--proponer' ? proponer(bases) :
        modo === '--cinco-minutos' ? medir(bases, Date.now(), 5) :
        medir(modo === undefined ? bases : null);
    console.log(JSON.stringify(muestra));
    if (!['muestra_en_objetivo', 'serie_en_objetivo', 'punto_reciente'].includes(muestra.resultado)) process.exitCode = 1;
}

module.exports = { medir, proponer, evaluarSerie, evaluarJornada };
