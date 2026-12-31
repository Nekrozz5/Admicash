const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const ejecutar = promisify(execFile);
const REGION = 'us-east-2';
const PREFIJO = 'arn:aws:ecs:us-east-2:195920580707:';
const SERVICIO = /^service\/(ProgramaCajasEcsDev-Cluster[A-Za-z0-9]+-[A-Za-z0-9]+)\/ProgramaCajasEcsDev-DemoService[A-Za-z0-9]+-[A-Za-z0-9]+$/;
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const rechazo = status => ({ ok: false, status });

function destino(arn) {
    if (typeof arn !== 'string' || !arn.startsWith(PREFIJO)) return null;
    const partes = SERVICIO.exec(arn.slice(PREFIJO.length));
    return partes && { cluster: PREFIJO + 'cluster/' + partes[1], servicio: arn };
}

function solicitudValida(datos) {
    return datos && typeof datos === 'object' && !Array.isArray(datos)
        && Object.keys(datos).length === 2 && Object.hasOwn(datos, 'csrf') && Object.hasOwn(datos, 'operacion')
        && typeof datos.csrf === 'string' && datos.csrf.length > 0
        && ['comprobar', 'encender', 'apagar'].includes(datos.operacion);
}

async function autorizar(csrf) {
    const { obtenerContextoTenantActual } = require('../tenancy/tenant-context');
    if (obtenerContextoTenantActual()) return rechazo(403);
    const { headers } = require('next/headers');
    const { consultarConSesionPlataforma } = require('./identidad-plataforma.repo');
    return consultarConSesionPlataforma({ method: 'POST', headers: await headers() },
        'negocios.leer', (_client, actor) => actor.id, csrf);
}

// Solo el rol de la tarea. No heredar perfiles, claves, endpoints o proxies
// del operador. Nunca se ejecuta un intérprete de comandos.
async function ecs(argumentos) {
    const uri = process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI;
    if (!uri?.startsWith('/v2/credentials/') || !UUID.test(uri.slice('/v2/credentials/'.length))) {
        throw new Error('Rol de tarea no disponible.');
    }
    const { stdout } = await ejecutar('/usr/local/bin/aws',
        ['ecs', ...argumentos, '--region', REGION, '--output', 'json', '--no-cli-pager'], {
            timeout: 6000, maxBuffer: 65536,
            env: {
                AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: uri, AWS_EC2_METADATA_DISABLED: 'true',
                AWS_CONFIG_FILE: '/dev/null', AWS_SHARED_CREDENTIALS_FILE: '/dev/null', AWS_MAX_ATTEMPTS: '1'
            }
        });
    return JSON.parse(stdout);
}

async function comprobarWeb() {
    const res = await fetch('https://demo.admicash.com/api/health', {
        credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(3000)
    });
    return res.status === 200 && (await res.json())?.status === 'ok';
}

async function describir(llamar, { cluster, servicio }) {
    const res = await llamar(['describe-services', '--cluster', cluster, '--services', servicio,
        '--query', '{fallos:failures,servicios:services[].[clusterArn,serviceArn,status,desiredCount,runningCount,pendingCount]}']);
    if (!Array.isArray(res?.fallos) || res.fallos.length || !Array.isArray(res.servicios)
        || res.servicios.length !== 1 || !Array.isArray(res.servicios[0]) || res.servicios[0].length !== 6) return null;
    const [grupo, arn, estado, deseadas, activas, pendientes] = res.servicios[0];
    if (grupo !== cluster || arn !== servicio || estado !== 'ACTIVE'
        || ![deseadas, activas, pendientes].every(n => n === 0 || n === 1)) return null;
    const estable = deseadas === activas && pendientes === 0;
    return { deseadas, estable };
}

async function presentar({ deseadas, estable }, salud) {
    let estado;
    if (!estable) estado = deseadas ? 'iniciando' : 'apagando';
    else if (!deseadas) estado = 'apagada';
    else {
        // Una tarea en ejecución no acredita que la entrada web responda.
        const responde = await salud().catch(() => false);
        estado = responde === true ? 'disponible' : 'incierta';
    }
    return { ok: true, status: 200, data: {
        estado, instante: new Date().toISOString(), puedeEncender: estado === 'apagada', puedeApagar: estable && deseadas === 1
    } };
}

// La ventana privada usa un solo proceso. Cubrir también el intervalo entre
// la lectura previa y la respuesta del servicio, compartido por las pestañas.
let cambioEnCurso = false;

// Las dependencias se fijan en el servidor. La acción solo pasa la solicitud.
function crearMandoDemo({ titular, arn, verificar, llamar, salud }) {
    const demo = destino(arn);
    return async function operar(datos) {
        if (!solicitudValida(datos)) return rechazo(400);
        const { operacion, csrf } = datos;
        let reservado = false;
        try {
            const sesion = await verificar(csrf);
            if (!sesion.ok) return rechazo(sesion.status);
            if (!demo || !UUID.test(titular)) return rechazo(404);
            if (sesion.data !== titular) return rechazo(403);

            // La transacción de identidad ya terminó. Verificar el ARN y
            // los contadores antes de escribir y volver a leer tras el cambio.
            if (cambioEnCurso) return rechazo(409);
            if (operacion !== 'comprobar') {
                cambioEnCurso = true;
                reservado = true;
            }
            let actual = await describir(llamar, demo);
            if (!actual) return rechazo(503);
            if (operacion !== 'comprobar') {
                const cantidad = operacion === 'encender' ? 1 : 0;
                if (!actual.estable || actual.deseadas === cantidad) return rechazo(409);
                const confirmado = await llamar(['update-service', '--cluster', demo.cluster, '--service', demo.servicio,
                    '--desired-count', String(cantidad), '--query', 'service.serviceArn']);
                if (confirmado !== demo.servicio) return rechazo(503);
                actual = await describir(llamar, demo);
                if (actual?.deseadas !== cantidad) return rechazo(503);
            }
            return await presentar(actual, salud);
        } catch {
            // La solicitud pudo aplicarse aunque se perdiera la respuesta.
            return rechazo(503);
        } finally {
            if (reservado) cambioEnCurso = false;
        }
    };
}

// Solo para el frontal HTTPS de prueba. La primera lectura tras una orden
// observa la transición y la siguiente ya ve la tarea en el estado solicitado.
function simuladorLocal() {
    const arn = PREFIJO + 'service/ProgramaCajasEcsDev-ClusterTEST-local/ProgramaCajasEcsDev-DemoServiceTEST-local';
    const { cluster } = destino(arn);
    let deseadas = 0, activas = 0;
    async function llamar(args) {
        if (args[0] === 'update-service') {
            deseadas = Number(args[args.indexOf('--desired-count') + 1]);
            return arn;
        }
        const fila = [cluster, arn, 'ACTIVE', deseadas, activas, 0];
        activas = deseadas;
        return { fallos: [], servicios: [fila] };
    }
    return { arn, llamar, salud: async () => true };
}

let simulador;

function configuracion() {
    const titular = process.env.PANEL_DEMO_TITULAR_ID;
    const arn = process.env.PANEL_DEMO_SERVICIO_ARN;
    if (process.env.PANEL_HABILITADO !== 'true' || !UUID.test(titular)) return null;
    if (process.env.PANEL_DEMO_SIMULADA === 'true') {
        if (process.env.NODE_ENV !== 'test' || process.env.PANEL_ORIGEN !== 'https://panel.admicash.test' || arn) return null;
        simulador ??= simuladorLocal();
        return { titular, ...simulador };
    }
    if (process.env.NODE_ENV !== 'production' || process.env.PANEL_ORIGEN !== 'https://panel.admicash.com'
        || !destino(arn)) return null;
    return { titular, arn, llamar: ecs, salud: comprobarWeb };
}

function demoHabilitada(actor) {
    const config = configuracion();
    return config !== null && config.titular === actor;
}

async function operarDemo(datos) {
    const config = configuracion();
    if (!config) return rechazo(404);
    return crearMandoDemo({ ...config, verificar: autorizar })(datos);
}

module.exports = { demoHabilitada, operarDemo, crearMandoDemo };
