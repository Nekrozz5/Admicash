'use strict';

// Solo mantenimiento. Recibe los ARN del coordinador de la ronda ya terminada.
// No enumera tareas, no las lanza y nunca convierte una respuesta incierta en omisión.
const { execFile } = require('node:child_process');
const { promisify, isDeepStrictEqual } = require('node:util');
const { GetBucketVersioningCommand, GetBucketLifecycleConfigurationCommand,
    GetObjectCommand } = require('@aws-sdk/client-s3');
const { crearVigilancia } = require('./comprobantes-copias');
const retencion = require('../../deploy/s3-backup-lifecycle.json');

const ejecutar = promisify(execFile);
const region = 'us-east-2';
const campos = 'tasks[].{taskArn:taskArn,clusterArn:clusterArn,taskDefinitionArn:taskDefinitionArn,' +
    'startedBy:startedBy,createdAt:createdAt,stoppedAt:stoppedAt,lastStatus:lastStatus,stopCode:stopCode,' +
    'containers:containers[].{name:name,lastStatus:lastStatus,imageDigest:imageDigest,exitCode:exitCode}}';

function exigir(ok) {
    if (!ok) throw new Error('Lectura de la ronda incompleta.');
}

// El stack añade la limpieza de marcadores a la retención del JSON base.
// S3 admite un filtro vacío, un prefijo vacío o Filter.Prefix vacío.
function comprobarRetencion(reglas) {
    const esperadas = [...retencion.Rules, {
        ID: 'remove-expired-delete-markers', Status: 'Enabled',
        Filter: { Prefix: '' }, Expiration: { ExpiredObjectDeleteMarker: true }
    }];
    exigir(Array.isArray(reglas) && reglas.length === esperadas.length);
    for (const esperada of esperadas) {
        const regla = reglas.find(r => r.ID === esperada.ID);
        exigir(regla);
        const { Prefix, ...resto } = regla;
        if (Prefix !== undefined || isDeepStrictEqual(resto.Filter, {})) {
            exigir(Prefix === undefined || (Prefix === '' && resto.Filter === undefined));
            resto.Filter = { Prefix: '' };
        }
        exigir(isDeepStrictEqual(resto, esperada));
    }
}

async function leerCli(args, signal) {
    const { stdout } = await ejecutar('aws', args, {
        signal, timeout: 10000, maxBuffer: 2097152, encoding: 'utf8'
    });
    return JSON.parse(stdout);
}

function utc(valor) {
    exigir(typeof valor === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(valor));
    return new Date(valor).toISOString();
}

async function eventosDe(cli, id) {
    const eventos = [];
    let token;
    for (let pagina = 0; pagina < 8; pagina++) {
        const respuesta = await cli('logs', 'get-log-events', '--log-group-name', '/ecs/programa-cajas-dev',
            '--log-stream-name', 'app/App/' + id, '--start-from-head', '--no-paginate',
            ...(token ? ['--next-token=' + token] : []));
        const siguiente = respuesta.nextForwardToken;
        exigir(typeof siguiente === 'string' && siguiente.length > 0 && Array.isArray(respuesta.events));
        for (const e of respuesta.events) {
            exigir(typeof e.message === 'string' && eventos.length < 500);
            const evento = JSON.parse(e.message);
            exigir(evento && typeof evento === 'object' && !Array.isArray(evento));
            eventos.push(evento);
        }
        if (siguiente === token) {
            exigir(respuesta.events.length === 0 && eventos.length > 0);
            return eventos;
        }
        token = siguiente;
    }
    throw new Error('Registro incompleto.');
}

function crearVigilanciaAws({ plan, perfil, s3, esperarTareas, leerReferencia, directorio, observadorActivo,
    reloj, consultar = leerCli }) {
    plan = structuredClone(plan);
    const { propietario, bucket, cluster, definiciones } = plan;
    exigir(typeof perfil === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(perfil) &&
        typeof esperarTareas === 'function' && typeof s3?.send === 'function');
    const prefijo = 'arn:aws:ecs:' + region + ':' + propietario + ':';
    const nombre = cluster.slice((prefijo + 'cluster/').length);
    exigir(cluster === prefijo + 'cluster/' + nombre && /^[\w-]+$/.test(nombre));
    const inicioTarea = prefijo + 'task/' + nombre + '/';
    const comun = { Bucket: bucket, ExpectedBucketOwner: propietario };

    async function obtenerTareas(contexto) {
        const { signal, ronda } = contexto;
        const ids = await esperarTareas(contexto);
        if (ids === null) return null;
        exigir(Array.isArray(ids) && ids.length === 3 && new Set(ids).size === 3 &&
            ids.every(id => typeof id === 'string' && id.startsWith(inicioTarea) &&
                /^[0-9a-f]{32}$/.test(id.slice(inicioTarea.length))));
        const cli = (...args) => consultar([...args, '--region', region, '--profile', perfil,
            '--no-cli-pager', '--output', 'json'], signal);
        const { tasks, failures } = await cli('ecs', 'describe-tasks', '--cluster', cluster, '--tasks', ...ids,
            '--query', '{tasks:' + campos + ',failures:failures}');
        exigir(Array.isArray(failures) && failures.length === 0 && Array.isArray(tasks) && tasks.length === 3 &&
            ids.every(id => tasks.some(t => t.taskArn === id)));
        for (const t of tasks) {
            exigir(t.clusterArn === cluster && t.startedBy === ronda && t.lastStatus === 'STOPPED' &&
                Object.values(definiciones).includes(t.taskDefinitionArn) && t.containers?.length === 1 &&
                t.containers[0].name === 'App' && t.containers[0].exitCode === 0 &&
                t.containers[0].imageDigest === plan.imagen);
        }
        exigir(await s3.config.region() === region);
        const enviar = comando => s3.send(comando, { abortSignal: signal });
        const versionado = await enviar(new GetBucketVersioningCommand(comun));
        exigir(versionado.Status === 'Enabled');
        const ciclo = await enviar(new GetBucketLifecycleConfigurationCommand(comun));
        comprobarRetencion(ciclo.Rules);
        return Promise.all(tasks.map(async t => ({
            ...t, createdAt: utc(t.createdAt), stoppedAt: utc(t.stoppedAt),
            eventos: await eventosDe(cli, t.taskArn.slice(inicioTarea.length))
        })));
    }

    return crearVigilancia({ plan, directorio, reloj, leerReferencia, observadorActivo, obtenerTareas,
        abrirObjeto: (parametros, signal) => s3.send(new GetObjectCommand(parametros), { abortSignal: signal })
    });
}

// Une las dos comprobaciones sin conceder una sesión del POS. La referencia
// externa y la lectura de las bases restauradas deben corresponder a esta ronda.
function coordinarEnsayo({ vigilancia, guardia, contrastar }) {
    let activa = false, ocupada = false, cerrada = false;
    function cerrar() {
        cerrada = true;
        activa = false;
        vigilancia.cerrar();
        guardia.cerrar();
    }
    function exigirVigencia() {
        exigir(!cerrada && vigilancia.estado().vigente);
    }
    async function ronda(signal) {
        exigir(!cerrada && !ocupada);
        ocupada = true;
        try {
            // El observador y el productor deben acordar el plazo antes de pedir tareas.
            const previa = await guardia.estado();
            exigir(previa.limiteMs === vigilancia.estado().limiteMs);
            const r = await vigilancia.ronda(signal);
            if (!r.aceptada) {
                exigir(r.vigente || r.causa === 'sin_corte' || r.causa === 'revocacion');
                return { recibida: false };
            }
            const { objetos, ronda } = r.acta;
            const corte = Math.min(...objetos.map(o => Date.parse(o.fecha)));
            const comprobantes = objetos.map(o => o.comprobante);
            const contraste = await contrastar({ ronda, signal });
            signal?.throwIfAborted();
            exigirVigencia();
            exigir(contraste.ronda === ronda && isDeepStrictEqual(contraste.comprobantes, comprobantes));
            const s = await guardia.contrastar(corte, contraste.origen, contraste.restaurado);
            signal?.throwIfAborted();
            exigirVigencia();
            exigir(s.disponible);
            activa = true;
            return { recibida: true, edadMs: s.edadMs, autoriza_operar: false };
        } catch {
            cerrar();
            throw new Error('Ensayo suspendido al recibir la ronda.');
        } finally {
            ocupada = false;
        }
    }
    async function ejecutar(orden, accion) {
        exigir(activa && !ocupada && !cerrada);
        ocupada = true;
        try {
            exigirVigencia();
            const resultado = await guardia.ejecutar(orden, () => {
                exigirVigencia();
                if (orden.tipo === 'baja') {
                    activa = false;
                    vigilancia.invalidar();
                }
                return accion();
            });
            if (orden.tipo === 'cobro') {
                exigir(resultado.negocio === orden.negocio);
                await guardia.confirmar(resultado);
                exigirVigencia();
            }
            return resultado;
        } catch {
            cerrar();
            throw new Error('Operación de ensayo suspendida. Conciliar antes de repetir.');
        } finally {
            ocupada = false;
        }
    }
    return { ronda, ejecutar, cerrar };
}

module.exports = { crearVigilanciaAws, coordinarEnsayo };
