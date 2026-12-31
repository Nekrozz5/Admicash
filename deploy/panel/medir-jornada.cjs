'use strict';

const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { closeSync, constants, fstatSync, openSync, lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { setTimeout: esperar } = require('node:timers/promises');
const { evaluarJornada, medir } = require('./recuperabilidad.cjs');

const paso = 5 * 60_000;
const diaMs = 86_400_000;
const ultimo = diaMs / paso + 1;

// Reutiliza la comprobación de identidad, región y base en cada lectura.
// Un punto vencido es evidencia válida aunque el comando termine con error.
function consultar(ejecutar = spawnSync) {
    const r = ejecutar('bash', ['deploy/aws-dev.sh', 'panel', 'recuperabilidad'], {
        env: { ...process.env, AWS_MAX_ATTEMPTS: '1' },
        encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL', maxBuffer: 8192
    });
    if (r.error || r.signal) return null;
    try {
        const muestra = JSON.parse(r.stdout);
        if (r.status === 0 && muestra.resultado === 'muestra_en_objetivo') return muestra;
        if (r.status === 1 && muestra.resultado === 'fuera_de_objetivo') return muestra;
    } catch { /* No copiar la salida del proveedor en el registro. */ }
    return null;
}

function leerPrivado(ruta, maximo, mensaje, opcional = false) {
    let fd;
    try {
        fd = openSync(ruta, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
        if (opcional && error.code === 'ENOENT') return null;
        throw error;
    }
    try {
        const info = fstatSync(fd);
        if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) || info.size > maximo) {
            throw new Error(mensaje);
        }
        return readFileSync(fd, 'utf8');
    } finally {
        closeSync(fd);
    }
}

function directorio(raiz) {
    const dir = join(raiz, 'd08-jornadas');
    mkdirSync(raiz, { recursive: true, mode: 0o700 });
    if (!lstatSync(raiz).isDirectory()) throw new Error('Raíz de trabajo incorrecta.');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const info = lstatSync(dir);
    if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) {
        throw new Error('Se requiere un directorio privado.');
    }
    return dir;
}

function abrir(raiz, dia) {
    const dir = directorio(raiz);
    const ruta = join(dir, dia + '.json');
    const previo = leerPrivado(ruta, 131072, 'Archivo de jornada inseguro.', true);
    let registros = [];
    if (previo !== null) {
        const datos = JSON.parse(previo);
        if (datos.dia !== dia || !Array.isArray(datos.registros) || Object.keys(datos).length !== 2) {
            throw new Error('Registro de otra jornada.');
        }
        registros = datos.registros;
    }
    function guardar() {
        const temporal = join(dir, '.' + randomUUID() + '.tmp');
        writeFileSync(temporal, JSON.stringify({ dia, registros }) + '\n', { mode: 0o600, flag: 'wx', flush: true });
        renameSync(temporal, ruta);
    }
    return { registros, guardar };
}

function valida(muestra, desde, hasta) {
    if (!muestra || Object.hasOwn(muestra, 'instancias') || typeof muestra.observado !== 'string') return false;
    const hora = Date.parse(muestra.observado);
    if (!(hora >= desde && hora <= hasta)) return false;
    return evaluarJornada({ dia: muestra.observado.slice(0, 10), muestras: [muestra] }).resultado !== 'sin_medida';
}

function ventana(dia, ahora) {
    const limites = evaluarJornada({ dia, muestras: [] });
    const inicio = Date.parse(limites.apertura) - paso;
    const fin = Date.parse(limites.cierre);
    if (!Number.isFinite(inicio) || inicio - ahora() > diaMs) throw new Error('Fecha fuera de rango.');
    return { inicio, fin };
}

function comprobar(registros, inicio, ahora) {
    let siguiente = 0;
    for (const registro of registros) {
        const { indice, muestra } = registro;
        const desde = inicio + indice * paso;
        if (Object.keys(registro).length !== 2 || !Number.isInteger(indice) || indice < siguiente ||
            indice > ultimo || desde > ahora() || (muestra !== null && !valida(muestra, desde, Math.min(ahora(), desde + paso + 60_000)))) {
            throw new Error('Registro de jornada inválido.');
        }
        siguiente = indice + 1;
    }
    return siguiente;
}

function resumir(dia, registros) {
    const muestras = registros.map(r => r.muestra).filter(Boolean);
    const evaluacion = evaluarJornada({ dia, muestras });
    const errores = registros.length - muestras.length;
    const omitidas = ultimo + 1 - registros.length;
    const resultado = errores && evaluacion.resultado === 'serie_en_objetivo' ? 'sin_medida' : evaluacion.resultado;
    return { ...evaluacion, resultado, errores, omitidas, autoriza_operar: false };
}

// Mientras dura la jornada, no alternar el recolector continuo y el conector.
function seleccionar(dir, dia, modo) {
    const ruta = join(dir, dia + '.modo');
    try {
        writeFileSync(ruta, modo, { mode: 0o600, flag: 'wx', flush: true });
    } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        if (leerPrivado(ruta, 16, 'Jornada reservada por otro método.') !== modo) {
            throw new Error('Jornada reservada por otro método.');
        }
    }
}

// La reserva se persiste antes de la llamada externa. Un corte deja una
// lectura fallida y nunca autoriza una segunda consulta en ese intervalo.
function conector(modo, dia, entrada, { raiz = 'scratch', ahora = Date.now, leer = consultar } = {}) {
    // Ambos transportes comparten el mismo contador. Liberar el bloqueo antes
    // de consultar para que una interrupción no impida medir el resto del día.
    if (modo === '--intervalo') {
        const reserva = conector('--reservar', dia, null, { raiz, ahora });
        if (ahora() >= Date.parse(reserva.hasta)) throw new Error('Reserva vencida.');
        const muestra = leer();
        return conector('registrarLocal', dia, { indice: reserva.indice, muestra }, { raiz, ahora });
    }
    const { inicio, fin } = ventana(dia, ahora);
    const instante = ahora();
    const indice = Math.floor((instante - inicio) / paso);
    if (modo !== '--resumen' && (indice < 0 || indice > ultimo)) throw new Error('Fuera de la jornada.');
    const dir = directorio(raiz);
    const bloqueo = join(dir, dia + '.lock');
    mkdirSync(bloqueo, { mode: 0o700 });
    try {
        const { registros, guardar } = abrir(raiz, dia);
        const siguiente = comprobar(registros, inicio, ahora);
        if (modo === '--resumen') return resumir(dia, registros);
        seleccionar(dir, dia, 'conector');
        const ruta = join(dir, dia + '.reserva');
        if (modo === '--reservar') {
            if (siguiente > indice) throw new Error('Intervalo ya reservado.');
            const temporal = join(dir, '.' + randomUUID() + '.tmp');
            writeFileSync(temporal, JSON.stringify({ indice, instante }), { mode: 0o600, flag: 'wx', flush: true });
            renameSync(temporal, ruta);
            registros.push({ indice, muestra: null });
            guardar();
            return { indice, hasta: new Date(Math.min(inicio + (indice + 1) * paso, fin + paso)).toISOString() };
        }
        const ultimoRegistro = registros.at(-1);
        if (!['--registrar', 'registrarLocal'].includes(modo) ||
            ultimoRegistro?.indice !== indice || ultimoRegistro.muestra !== null ||
            entrada?.indice !== indice) throw new Error('Sin reserva pendiente.');
        const reserva = JSON.parse(leerPrivado(ruta, 128, 'Reserva insegura.'));
        if (reserva.indice !== indice || !Number.isSafeInteger(reserva.instante) ||
            reserva.instante < inicio + indice * paso) throw new Error('Reserva incorrecta.');
        let muestra;
        if (modo === 'registrarLocal') {
            muestra = entrada.muestra;
        } else {
            const fecha = Date.parse(entrada.observado);
            if (Object.keys(entrada).sort().join() !== 'dias,estado,id,indice,observado,punto' ||
                !Number.isFinite(fecha) || new Date(fecha).toISOString() !== entrada.observado) {
                throw new Error('Lectura fuera del intervalo.');
            }
            muestra = medir([entrada], fecha);
        }
        if (!valida(muestra, reserva.instante, instante)) throw new Error('Lectura no válida.');
        ultimoRegistro.muestra = muestra;
        guardar();
        return { indice, resultado: muestra.resultado, edadSegundos: muestra.edadSegundos };
    } finally {
        rmdirSync(bloqueo);
    }
}

// Los índices son horarios previstos, nunca horas de observación inventadas.
// Se conserva el instante real y no se rellenan huecos tras una suspensión.
async function registrar(dia, { raiz, leer, ahora, dormir, informar }) {
    const { inicio, fin } = ventana(dia, ahora);
    const { registros, guardar } = abrir(raiz, dia);
    let siguiente = comprobar(registros, inicio, ahora);
    if (siguiente <= ultimo && ahora() < fin + paso) seleccionar(directorio(raiz), dia, 'continuo');
    while (siguiente <= ultimo && ahora() < fin + paso) {
        const espera = inicio + siguiente * paso - ahora();
        if (espera > 0) {
            await dormir(espera);
            continue;
        }
        const antes = ahora();
        const indice = Math.floor((antes - inicio) / paso);
        if (indice > ultimo) break;
        if (indice < siguiente) throw new Error('Reloj local inconsistente.');
        const dato = leer();
        const muestra = valida(dato, antes, Math.min(ahora(), antes + 60_000)) ? dato : null;
        registros.push({ indice, muestra });
        guardar();
        informar({ indice, resultado: muestra?.resultado ?? 'sin_medida' });
        siguiente = indice + 1;
        // Evitar repetir un fallo de permisos o de configuración durante todo el día.
        if (!muestra && registros.at(-2)?.muestra === null) break;
    }
    return resumir(dia, registros);
}

module.exports = { consultar, registrar, conector };

if (require.main === module && process.argv.length === 4) {
    try {
        const [modo, dia] = process.argv.slice(2);
        if (!['--reservar', '--registrar', '--resumen', '--intervalo'].includes(modo)) throw new Error();
        const entrada = modo === '--registrar' ? JSON.parse(readFileSync(0, 'utf8')) : null;
        const r = conector(modo, dia, entrada);
        console.log(JSON.stringify(r));
        if (r.resultado && !['muestra_en_objetivo', 'serie_en_objetivo'].includes(r.resultado)) process.exitCode = 1;
    } catch {
        console.error('No se autorizó la lectura o el registro. No repetir la consulta de este intervalo.');
        process.exitCode = 1;
    }
} else if (require.main === module) {
    const informar = dato => console.log(JSON.stringify(dato));
    registrar(process.argv.length === 3 ? process.argv[2] : null, {
        raiz: 'scratch', leer: consultar, ahora: Date.now, dormir: esperar, informar
    }).then(resumen => {
        informar(resumen);
        if (resumen.resultado !== 'serie_en_objetivo') process.exitCode = 1;
    }).catch(() => {
        console.error('No se pudo registrar la jornada. Comprueba la fecha, el reloj y el archivo privado.');
        process.exitCode = 1;
    });
}
