'use strict';

// BKP-001. Solo el observador de mantenimiento recibe resultados de proveedores
// de confianza. No aceptar actas del navegador ni conceder acceso al POS.
const { createHash, randomUUID } = require('node:crypto');
const { lstatSync, readdirSync, renameSync } = require('node:fs');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const { join, dirname, resolve } = require('node:path');

const { crearSupervisor } = require('../supervisar-copias');
const { validarPiloto } = require('./pareja-recuperacion');
const etapas = ['programa', 'operativas', 'restaurar0'];
const identificador = /^\d{8}T\d{9}Z-[a-f0-9-]{36}$/;
const sha = valor => createHash('sha256').update(valor).digest('hex');

class Rechazo extends Error {}
function exigir(condicion, causa) {
    if (!condicion) throw new Rechazo('Comprobante rechazado: ' + causa);
}

function instante(utc) {
    const ms = Date.parse(utc);
    exigir(Number.isFinite(ms) && new Date(ms).toISOString() === utc, 'hora UTC');
    return ms;
}

// Una publicación en el log puede preceder a una salida fallida. Cotejar la
// descripción terminal contra las revisiones previstas fuera de esas tareas.
function terminal(t, plan, etapa, ronda, desde, ahora) {
    const app = t.containers?.[0];
    exigir(t.clusterArn === plan.cluster && t.taskDefinitionArn === plan.definiciones[etapa] &&
        t.startedBy === ronda && typeof t.taskArn === 'string' && t.taskArn.length > 0 &&
        t.containers?.length === 1 && app?.name === 'App' && app.imageDigest === plan.imagen &&
        t.lastStatus === 'STOPPED' && app.lastStatus === 'STOPPED' && app.exitCode === 0 &&
        t.stopCode === 'EssentialContainerExited', 'tarea');
    const inicio = instante(t.createdAt), fin = instante(t.stoppedAt);
    exigir(inicio >= desde && inicio < fin && fin <= ahora, 'plazo de tarea');
    exigir(Array.isArray(t.eventos) && t.eventos.length > 0, 'eventos');
    let actual = inicio;
    for (const [i, e] of t.eventos.entries()) {
        // El primer resumen individual no tiene hora y precede al segundo corte.
        const intermedio = etapa === 'operativas' && plan.piloto !== undefined && i === 1 && e.total === 1;
        const ts = instante(e.utc ?? e.corte ?? (intermedio ? t.eventos[0].corte : t.stoppedAt));
        exigir(ts >= actual && ts <= fin && (e.estado === undefined || e.estado === 'ok'), 'secuencia');
        actual = ts;
    }
    return { estado: 'STOPPED', salida: 0, inicio: t.createdAt, fin: t.stoppedAt, tarea: sha(t.taskArn) };
}

function restauracion(eventos, copia, base, vecino, actividad, registrosControl) {
    const esquema = vecino ? 'v30' : 'control';
    const salida = [];
    function tomar(evento, fase) {
        const e = eventos[salida.length];
        exigir(e?.evento === evento && instante(e.utc) >= instante(copia.corte), 'fases de restauración');
        const marca = { evento, utc: e.utc };
        if (fase) {
            exigir(e.fase === fase && e.tenant === vecino && e.estado === 'ok', 'continuidad del vecino');
            Object.assign(marca, { fase, tenant: vecino, estado: 'ok' });
        }
        salida.push(marca);
        return e;
    }
    const descarga = tomar('dump_verificado');
    exigir(descarga.key === copia.key && descarga.versionId === copia.versionId, 'versión restaurada');
    if (vecino) tomar('lectura_segundo_tenant', 'antes');
    const { destino } = tomar('creacion_temporal_inicio');
    const prefijo = 'restore_' + base.slice(0, 22).replaceAll('-', '_') + '_';
    exigir(typeof destino === 'string' && destino.startsWith(prefijo) &&
        /^[a-f0-9]{32}$/.test(destino.slice(prefijo.length)), 'destino temporal');
    tomar('pg_restore_inicio');
    let durante = 0;
    while (vecino && eventos[salida.length]?.evento === 'lectura_segundo_tenant') {
        tomar('lectura_segundo_tenant', 'durante');
        durante++;
    }
    exigir(tomar('pg_restore_fin').estado === 'ok', 'pg_restore');
    salida.at(-1).estado = 'ok';
    let validacion;
    if (vecino) {
        const { cantidad } = tomar('lecturas_solapadas');
        exigir(Number.isInteger(cantidad) && cantidad > 0 && cantidad === durante, 'lecturas solapadas');
        salida.at(-1).cantidad = cantidad;
        validacion = tomar('esquema_v30_verificado');
        exigir(validacion.destino === destino && validacion.pagos_validos === true &&
            validacion.saldos_validos === true && validacion.movimientos_validos === true &&
            validacion.turnos_validos === true && validacion.fiscal === true, 'datos operativos');
        tomar('lectura_segundo_tenant', 'despues');
    }
    const baja = tomar('temporal_eliminada');
    if (vecino) tomar('lectura_segundo_tenant', 'despues_de_eliminar');
    const fin = tomar('restauracion_verificada');
    exigir(eventos.length === salida.length && baja.destino === destino && fin.destino === destino &&
        Number.isSafeInteger(fin.oid) && fin.oid > 0 && baja.oid === fin.oid &&
        (!vecino || validacion.oid === fin.oid), 'retirada');
    // El plan se fija antes de la ronda. No inferir el inventario de la propia copia.
    exigir(fin.coincide === true && fin.esquema === esquema && fin.corte === copia.corte &&
        (vecino ? fin.tablas === (actividad ? 63 : 62) && (fin.actividad === true) === actividad && fin.migraciones === 30 &&
            Number.isSafeInteger(fin.usuariosMuestreados) && fin.usuariosMuestreados > 0 :
            fin.tablas === 16 && fin.registros === registrosControl), 'inventario');
    Object.assign(salida.at(-1), { coincide: true, esquema, corte: fin.corte, tablas: fin.tablas });
    if (!vecino) salida.at(-1).registros = fin.registros;
    return salida;
}

function comprobarPadron(filas, negocios) {
    exigir(Array.isArray(filas) && filas.length === 4 &&
        filas.every(f => typeof f?.slug === 'string' && f.slug.length > 0) &&
        new Set(filas.map(f => f.slug)).size === 4 &&
        negocios.every(slug => filas.some(f => f.slug === slug && f.estado === 'activo' && f.version === 30)) &&
        filas.some(f => f.slug === 'tresaromas' && f.estado === 'suspendido' && f.version === 30) &&
        filas.some(f => f.estado === 'archivado'), 'padrón independiente');
}

function parRespaldado(eventos, piloto) {
    if (piloto) {
        // r5 ejecuta dos respaldos por alias en la misma tarea. --all incluye al suspendido.
        exigir(eventos.length === 4, 'cantidad de respaldos');
        const [a, finA, b, finB] = eventos;
        for (const [copia, fin] of [[a, finA], [b, finB]]) {
            exigir(identificador.test(copia.ejecucion) && fin.ejecucion === copia.ejecucion &&
                fin.total === 1 && fin.exitosos === 1 && fin.fallidos === 0, 'resultado de respaldo');
        }
        exigir(a.ejecucion !== b.ejecucion, 'ejecución repetida');
        return [a, b];
    }
    const [a, b, resumen] = eventos;
    exigir(eventos.length === 3 && identificador.test(a.ejecucion) &&
        b.ejecucion === a.ejecucion && resumen.ejecucion === a.ejecucion && resumen.total === 2 &&
        resumen.exitosos === 2 && resumen.fallidos === 0, 'resultado de respaldo');
    return [a, b];
}

async function comprobarObjeto(abrir, plan, base, copia, fin, ref, signal) {
    const { key, versionId, corte } = copia;
    exigir(typeof versionId === 'string' && /^[a-zA-Z0-9_./+=~-]{1,1024}$/.test(versionId) &&
        versionId !== 'null' && ref?.base === base && ref.key === key && ref.versionId === versionId &&
        ref.corte === corte && ref.tablas === fin.tablas &&
        (base !== 'control_plane' || ref.registros === fin.registros), 'referencia independiente');
    const objeto = await abrir({ Bucket: plan.bucket, ExpectedBucketOwner: plan.propietario,
        Key: key, VersionId: versionId, ChecksumMode: 'ENABLED' }, signal);
    const metadata = objeto.Metadata;
    const hash = createHash('sha256');
    let bytes = 0;
    try {
        exigir(objeto.VersionId === versionId && objeto.ServerSideEncryption === 'AES256' &&
            metadata?.formato === '1' && metadata.corte === corte && metadata.version === fin.esquema &&
            metadata.tablas === String(fin.tablas) && /^[a-f0-9]{64}$/.test(metadata.inventario) &&
            ref.inventario === metadata.inventario, 'metadatos');
        for await (const bloque of objeto.Body) {
            signal?.throwIfAborted();
            bytes += bloque.length;
            hash.update(bloque);
        }
    } finally {
        objeto.Body?.destroy?.();
    }
    const digest = hash.digest();
    exigir(bytes > 0 && bytes === objeto.ContentLength && digest.toString('base64') === objeto.ChecksumSHA256 &&
        digest.toString('hex') === ref.sha256, 'integridad');
    return { base, esquema: fin.esquema, version: versionId, sha256: ref.sha256, corte: instante(corte),
        verificado: true, bytes };
}

// El iniciador vincula las tres tareas mediante startedBy. La referencia se
// obtiene por otro canal y solo después de conciliar confirmaciones y bajas.
function crearVigilancia({ plan, obtenerTareas, leerReferencia, abrirObjeto, directorio, observadorActivo,
    reloj = () => [Date.now(), performance.now()] }) {
    plan = structuredClone(plan);
    const { negocios, definiciones, cluster, imagen, bucket, propietario } = plan;
    exigir(Array.isArray(negocios) && negocios.length === 2 && cluster && bucket &&
        [obtenerTareas, leerReferencia, abrirObjeto, observadorActivo].every(fn => typeof fn === 'function') &&
        (directorio === undefined || (directorio && resolve(directorio) === directorio)) &&
        /^\d{12}$/.test(propietario) && /^sha256:[a-f0-9]{64}$/.test(imagen) &&
        etapas.every(k => typeof definiciones[k] === 'string' && definiciones[k]) &&
        new Set(etapas.map(k => definiciones[k])).size === 3, 'plan');
    const piloto = plan.piloto !== undefined;
    if (piloto) {
        exigir(negocios[0] === 'cafeteria' && negocios[1] === validarPiloto(plan.piloto), 'pareja piloto');
    }
    const bases = ['control_plane', ...negocios];
    const usados = new Set();
    const publicadas = new Set();
    let acta;
    function comprobarObservador() {
        exigir(observadorActivo() === true, 'observador ausente');
        if (directorio) {
            for (const ruta of [dirname(directorio), directorio]) {
                const st = lstatSync(ruta);
                exigir(st.isDirectory() && st.uid === process.getuid() && (st.mode & 0o777) === 0o700, 'directorio privado');
            }
            const entradas = readdirSync(directorio, { withFileTypes: true });
            exigir(entradas.every(e => /^ronda-\d{3}$/.test(e.name)), 'parada o entrada inesperada');
            exigir(entradas.length === publicadas.size && entradas.every(e => e.isDirectory() && publicadas.has(e.name)),
                'entrega anterior o ausente');
        }
    }
    async function verificar({ desde, signal, restanteMs }) {
        comprobarObservador();
        const ronda = randomUUID();
        const datos = await obtenerTareas({ ronda, desde, signal, restanteMs });
        comprobarObservador();
        if (datos === null) return null; // Omisión explícita. Nunca ante una salida incierta.
        const ahora = reloj()[0];
        exigir(Array.isArray(datos) && datos.length === 3, 'ronda incompleta');
        const tareas = {};
        const eventos = {};
        for (const etapa of etapas) {
            const t = datos.find(x => x.taskDefinitionArn === definiciones[etapa]);
            exigir(t && !usados.has(t.taskArn), 'tarea ausente o repetida');
            tareas[etapa] = terminal(t, plan, etapa, ronda, desde, ahora);
            usados.add(t.taskArn);
            eventos[etapa] = t.eventos;
        }
        const [control, ...central] = eventos.programa;
        const [a, b] = parRespaldado(eventos.operativas, piloto);
        exigir(control?.evento === 'control_respaldado' &&
            /^control_plane\/control-\d{8}T\d{9}Z-[a-f0-9-]{36}\.dump$/.test(control.key), 'resultado de respaldo');
        const copias = [control, a, b];
        for (const [i, copia] of copias.entries()) {
            const tarea = i ? tareas.operativas : tareas.programa;
            const t = instante(copia.corte);
            exigir(t >= instante(tarea.inicio) && t <= instante(tarea.fin), 'corte ajeno');
            const base = bases[i];
            if (i) exigir(copia.tenant === base && copia.estado === 'ok' && copia.esquema === 'v30' &&
                copia.key === base + '/caja-backup-' + base + '-s1-' + copia.ejecucion + '.dump', 'negocio');
        }
        const restaurar = eventos.restaurar0;
        const separacion = restaurar.findIndex((e, i) => i > 0 && e.evento === 'dump_verificado');
        exigir(separacion > 0 && instante(tareas.restaurar0.inicio) >= instante(tareas.operativas.fin),
            'restauración prematura');
        const partes = [central, restaurar.slice(0, separacion), restaurar.slice(separacion)];
        const restauradas = partes.map((p, i) =>
            restauracion(p, copias[i], bases[i], i && bases[3 - i], plan.actividad === true, piloto ? 4 : 3));
        const ref = await leerReferencia({ ronda, signal });
        exigir(ref?.ronda === ronda && Array.isArray(ref.bases) && ref.bases.length === 3, 'registro independiente');
        if (piloto) comprobarPadron(ref.padron, negocios);
        const lote = [];
        for (const [i, base] of bases.entries()) {
            signal?.throwIfAborted();
            lote.push(await comprobarObjeto(abrirObjeto, plan, base, copias[i], restauradas[i].at(-1),
                ref.bases[i], signal));
        }

        // Contrato de observador.py. Una ronda por entrega. No copiar líneas de
        // log ni claves de objetos, versiones, OID o nombres de las temporales.
        const fin = t => ({ evento: 'fin_ronda', utc: t.fin });
        tareas.programa.eventos = [{ evento: 'control_respaldado', corte: control.corte },
            ...restauradas[0], fin(tareas.programa)];
        tareas.operativas.eventos = [a, b].map(({ tenant, esquema, corte }) => ({ tenant, esquema, corte, estado: 'ok' }));
        tareas.operativas.eventos.push({ total: 2, exitosos: 2, fallidos: 0 }, fin(tareas.operativas));
        tareas.restaurar0.eventos = [...restauradas[1], ...restauradas[2]];
        for (const t of Object.values(tareas)) {
            Object.assign(t, { limpia: true, creacion: true, versiones: true });
            for (const e of t.eventos) e.ronda = 0;
        }
        const objetos = lote.map(({ base, bytes, version, sha256 }, i) => ({
            ronda: 0, base, bytes, tablas: ref.bases[i].tablas, fecha: copias[i].corte,
            sha: true, cifrado: true, version: true,
            comprobante: sha(JSON.stringify([ronda, base, copias[i].key, version, sha256, ref.bases[i].inventario]))
        }));
        acta = { ronda, tareas, objetos, final: { utc: new Date(reloj()[0]).toISOString() }, autoriza_operar: false };
        return lote;
    }

    async function publicar({ numero, vigente }) {
        if (directorio) await entregarActa(directorio, numero, acta, nombre => {
            comprobarObservador();
            exigir(vigente() && !publicadas.has(nombre), 'ventana cerrada');
            publicadas.add(nombre);
        });
        comprobarObservador();
    }
    const supervisor = crearSupervisor({ negocios, reloj, preventivo: true, verificar, publicar,
        rpoMinutos: plan.rpoMinutos });
    function estado() {
        try {
            comprobarObservador();
        } catch {
            supervisor.cerrar();
        }
        return supervisor.estado();
    }
    async function ronda(signal) {
        try {
            const r = await supervisor.ronda(signal);
            const actual = estado();
            if (!r.aceptada || !actual.vigente) return { ...actual, aceptada: false };
            return { ...actual, aceptada: true, acta };
        } catch (error) {
            if (error instanceof Rechazo) throw error;
            throw new Rechazo('Comprobante rechazado: fallo de proveedor o entrega');
        }
    }
    const { invalidar, cerrar } = supervisor;
    return { estado, invalidar, cerrar, ronda };
}

// El observador vigila una carpeta vacía bajo un padre privado. El staging
// debe quedar fuera de esa carpeta y en el mismo sistema de archivos.
async function entregarActa(directorio, numero, acta, comprobar) {
    exigir(Number.isInteger(numero) && numero > 0 && numero <= 999, 'número de ronda');
    const nombre = 'ronda-' + String(numero).padStart(3, '0');
    const temporal = await mkdtemp(join(dirname(directorio), '.ronda-'));
    try {
        const cuerpo = JSON.stringify(acta) + '\n';
        const opciones = { mode: 0o600, flag: 'wx', flush: true };
        await writeFile(join(temporal, 'acta.json'), cuerpo, opciones);
        await writeFile(join(temporal, 'SHA256SUMS'), sha(cuerpo) + '  acta.json\n', opciones);
        // Sin ceder el turno entre la comprobación de revocación y la entrega.
        comprobar(nombre);
        renameSync(temporal, join(directorio, nombre));
    } catch (error) {
        await rm(temporal, { recursive: true, force: true });
        throw error;
    }
}

module.exports = { crearVigilancia };
