'use strict';

// Barrera del generador sintético, sin interfaz HTTP ni conexiones a la aplicación.
const { fork } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { join, isAbsolute } = require('node:path');
const { isDeepStrictEqual: iguales } = require('node:util');
const { objetivos, ventanaMs } = require('./objetivos-recuperacion');

const huella = texto => createHash('sha256').update(texto).digest('hex');
const digest = valor => typeof valor === 'string' && /^[a-f0-9]{64}$/.test(valor);
const importe = n => Number.isSafeInteger(n) && n > 0;
const indice = negocio => ['A', 'B'].indexOf(negocio);

function exigir(ok) {
    if (!ok) throw new Error('Ensayo suspendido.');
}

function privado(ruta, carpeta) {
    const st = fs.lstatSync(ruta);
    exigir(st.uid === process.getuid() && (st.mode & 0o777) === (carpeta ? 0o700 : 0o600));
    exigir(carpeta ? st.isDirectory() : st.isFile() && st.nlink === 1 && st.size < 65536);
}

// Una sola ventana y un escritor. Conservar la última huella fuera de la carpeta.
// Un corte de escritura, un retroceso o un archivo adicional fuerzan conciliación.
function comprobarDiario(directorio, cabeza) {
    exigir(isAbsolute(directorio) && fs.realpathSync(directorio) === directorio);
    privado(directorio, true);
    exigir(fs.readdirSync(directorio).length === cabeza.n);
    let anterior = null;
    for (let n = 1; n <= cabeza.n; n++) {
        const archivo = join(directorio, n + '.json');
        privado(archivo, false);
        const texto = fs.readFileSync(archivo, 'utf8');
        const dato = JSON.parse(texto);
        exigir(dato.n === n && dato.anterior === anterior);
        anterior = huella(texto);
    }
    exigir(cabeza.hash === anterior);
}

function agregar(directorio, cabeza, evento) {
    const n = cabeza.n + 1;
    const texto = JSON.stringify({ n, anterior: cabeza.hash, evento }) + '\n';
    fs.writeFileSync(join(directorio, n + '.json'), texto, { flag: 'wx', mode: 0o600, flush: true });
    const fd = fs.openSync(directorio, 'r');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    return { n, hash: huella(texto) };
}

function crearGuardia(directorio, reloj = () => [Date.now(), performance.now()], rpoMinutos) {
    const { avisoMs, paradaMs, limiteMs, rtoMs } = objetivos(rpoMinutos);
    let cabeza = { n: 0, hash: null };
    comprobarDiario(directorio, cabeza);
    const [inicio, origen] = reloj();
    let pared = inicio, mono = origen, corte, pendiente, acceso, ultimo, detenida = false;
    const pagos = [[], []];
    let incidente, recuperacionMs = null;

    function medir() {
        const [ahora, t] = reloj();
        const pasado = Math.max(ahora - inicio, t - origen);
        const edad = Math.ceil(inicio + pasado - (corte ?? inicio));
        const recuperando = incidente && recuperacionMs === null;
        const margen = recuperando ? rtoMs - Math.max(ahora - incidente.pared, t - incidente.mono) : Infinity;
        if (!(ahora >= pared && t >= mono && Math.abs(ahora - inicio - (t - origen)) <= 1000 &&
            edad < paradaMs && pasado < ventanaMs && margen >= 0)) detenida = true;
        pared = ahora;
        mono = t;
        return { edadMs: corte === undefined ? null : edad, aviso: edad >= avisoMs, limiteMs,
            recuperacionMs, restanteMs: Math.floor(Math.min(paradaMs - edad, ventanaMs - pasado, margen)),
            disponible: !detenida && corte !== undefined && !pendiente, detenida, cabeza: { ...cabeza } };
    }

    function aplicar(m) {
        exigir(!medir().detenida);
        comprobarDiario(directorio, cabeza);
        const i = indice(m.negocio);
        let evento;
        if (m.tipo === 'contraste') {
            // Solo un contraste completo puede renovar la edad o levantar la pausa por baja.
            exigir(!pendiente || pendiente.tipo === 'baja');
            exigir(Number.isSafeInteger(m.inicio) && m.inicio >= (pendiente?.desde ?? inicio) &&
                m.inicio <= pared && (corte === undefined || m.inicio > corte));
            const ref = m.origen;
            exigir(iguales(ref, m.replica) && digest(ref.inventario) && iguales(ref.pagos, pagos));
            exigir(Array.isArray(ref.acceso) && ref.acceso.length === 2 && ref.acceso.every(digest));
            acceso ??= [...ref.acceso];
            exigir(iguales(ref.acceso, acceso));
            exigir(!medir().detenida);
            evento = { tipo: m.tipo, inicio: m.inicio, inventario: ref.inventario, acceso };
            ultimo = ref.inventario;
        } else if (m.tipo === 'incidente') {
            exigir(!incidente || recuperacionMs !== null);
            incidente = { pared, mono, confirmadas: new Set() };
            recuperacionMs = null;
            exigir(medir().disponible && ultimo && iguales(m.cabeza, cabeza));
            pendiente = evento = { tipo: m.tipo };
        } else if (m.tipo === 'recuperada') {
            exigir(pendiente?.tipo === 'incidente' && ultimo === m.referencia.inventario &&
                iguales(pagos, m.referencia.pagos) && iguales(acceso, m.referencia.acceso));
            evento = { tipo: m.tipo, inventario: ultimo };
            pendiente = null; // La promoción no rejuvenece el corte.
        } else if (m.tipo === 'confirmar') {
            exigir(pendiente?.tipo === 'cobro' && pendiente.negocio === m.negocio &&
                pendiente.centavos === m.centavos && digest(m.clave) && !pagos[i].some(p => p.clave === m.clave));
            pagos[i].push({ clave: m.clave, centavos: m.centavos });
            evento = { tipo: m.tipo, negocio: m.negocio, ...pagos[i].at(-1) };
            pendiente = null;
        } else if (m.tipo === 'cobro' || m.tipo === 'baja') {
            exigir(medir().disponible && i >= 0);
            evento = { tipo: m.tipo, negocio: m.negocio, desde: pared };
            if (m.tipo === 'cobro') {
                exigir(importe(m.centavos));
                evento.centavos = m.centavos;
                ultimo = null;
            } else {
                exigir(digest(m.acceso) && m.acceso !== acceso[i]);
                acceso[i] = evento.acceso = m.acceso;
            }
            pendiente = evento;
        } else exigir(m.tipo === 'estado');
        if (evento) cabeza = agregar(directorio, cabeza, evento);
        if (m.tipo === 'confirmar' && incidente && recuperacionMs === null) {
            exigir(!medir().detenida);
            incidente.confirmadas.add(m.negocio);
            if (incidente.confirmadas.size === 2) {
                recuperacionMs = Math.ceil(Math.max(pared - incidente.pared, mono - incidente.mono));
            }
        }
        if (m.tipo === 'contraste') {
            // Mantener el plazo anterior hasta que el archivo y su directorio estén sincronizados.
            exigir(!medir().detenida);
            corte = m.inicio;
            pendiente = null;
        }
        const estado = medir();
        exigir(!estado.detenida);
        return estado;
    }

    return { medir, procesar(m) {
        try { return aplicar(m); } catch {
            detenida = true;
            throw new Error('Ensayo suspendido.');
        }
    } };
}

// El observador se ejecuta sin variables del POS, sin canales de salida de datos y
// con su propio reloj. No se reanuda una ventana si se pierde este proceso.
if (require.main === module && process.send) {
    const guardia = crearGuardia(process.argv[2], undefined, Number(process.argv[3]));
    const timer = setInterval(() => {
        if (guardia.medir().detenida) process.exit(2);
    }, 250);
    process.on('disconnect', () => clearInterval(timer));
    process.on('message', ({ id, mensaje }) => {
        try { process.send({ id, estado: guardia.procesar(mensaje) }); }
        catch { process.exit(2); }
    });
}

function iniciarAdmision(directorio, rpoMinutos) {
    const perfil = objetivos(rpoMinutos);
    const hijo = fork(__filename, [directorio, String(perfil.rpoMinutos)], {
        env: {}, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc']
    });
    let cerrada = false, solicitud = 0, pendiente;
    function cerrar() {
        if (cerrada) return;
        cerrada = true;
        if (hijo.exitCode === null && hijo.signalCode === null) hijo.kill('SIGKILL');
        pendiente?.(null);
    }
    hijo.on('error', cerrar);
    hijo.on('exit', cerrar);
    hijo.on('message', respuesta => pendiente?.(respuesta));

    function pedir(mensaje) {
        exigir(!cerrada && !pendiente);
        return new Promise((resolve, reject) => {
            const id = ++solicitud;
            const inicio = performance.now(), pared = Date.now();
            const timer = setTimeout(cerrar, 2000);
            pendiente = respuesta => {
                pendiente = null;
                clearTimeout(timer);
                const duracion = Math.max(performance.now() - inicio, Date.now() - pared);
                if (cerrada || respuesta?.id !== id || duracion >= 2000 || Date.now() < pared ||
                    !(duracion < respuesta.estado?.restanteMs)) {
                    cerrar();
                    reject(new Error('Observador no disponible.'));
                } else resolve(respuesta.estado);
            };
            hijo.send({ id, mensaje }, error => { if (error) cerrar(); });
        });
    }
    async function ejecutar(orden, accion) {
        exigir(['baja', 'cobro'].includes(orden.tipo));
        await pedir(orden);
        exigir(!cerrada);
        // Un error deja el intento pendiente. Nunca reintentar automáticamente.
        return accion();
    }
    return { ejecutar, cerrar, estado: () => pedir({ tipo: 'estado' }),
        incidente: cabeza => pedir({ tipo: 'incidente', cabeza }),
        recuperada: referencia => pedir({ tipo: 'recuperada', referencia }),
        confirmar: datos => pedir({ ...datos, tipo: 'confirmar' }),
        contrastar: (inicio, origen, replica) => pedir({ tipo: 'contraste', inicio, origen, replica }) };
}

module.exports = { crearGuardia, iniciarAdmision, comprobarDiario };
