const test = require('node:test');
const assert = require('node:assert/strict');
const { crearMandoDemo, demoHabilitada, operarDemo } = require('../../server/repositories/demo-titular.repo');
const permisos = require('../../deploy/panel/permisos-demo.json');

const titular = '11111111-1111-4111-8111-111111111111';
const prefijo = 'arn:aws:ecs:us-east-2:195920580707:';
const grupo = 'ProgramaCajasEcsDev-ClusterABCD1234-ensayo';
const cluster = prefijo + 'cluster/' + grupo;
const servicio = 'ProgramaCajasEcsDev-DemoServiceABCD1234-ensayo';
const arn = prefijo + 'service/' + grupo + '/' + servicio;
const web = arn.replace('DemoService', 'Service');

test('la configuración separa el simulador local del único servicio de producción', async t => {
    const anterior = process.env;
    t.after(() => { process.env = anterior; });
    const produccion = {
        NODE_ENV: 'production', PANEL_HABILITADO: 'true', PANEL_ORIGEN: 'https://panel.admicash.com',
        PANEL_DEMO_TITULAR_ID: titular, PANEL_DEMO_SERVICIO_ARN: arn
    };
    const local = {
        NODE_ENV: 'test', PANEL_HABILITADO: 'true', PANEL_ORIGEN: 'https://panel.admicash.test',
        PANEL_DEMO_TITULAR_ID: titular, PANEL_DEMO_SIMULADA: 'true'
    };
    for (const entorno of [local, produccion]) {
        process.env = entorno;
        assert.equal(demoHabilitada(titular), true);
        assert.equal(demoHabilitada('otro'), false);
    }
    for (const entorno of [
        {}, { ...produccion, PANEL_HABILITADO: 'false' }, { ...produccion, PANEL_DEMO_SERVICIO_ARN: web },
        { ...produccion, PANEL_DEMO_SERVICIO_ARN: '' }, { ...produccion, PANEL_DEMO_TITULAR_ID: '' },
        { ...produccion, PANEL_DEMO_SIMULADA: 'true' }, { ...produccion, PANEL_ORIGEN: local.PANEL_ORIGEN },
        { ...local, PANEL_DEMO_SERVICIO_ARN: arn }, { ...local, PANEL_ORIGEN: produccion.PANEL_ORIGEN },
        { ...local, NODE_ENV: 'production' }, { ...local, PANEL_DEMO_SIMULADA: 'false' }
    ]) {
        process.env = entorno;
        assert.equal(demoHabilitada(titular), false);
        assert.equal((await operarDemo({ csrf: 'ensayo', operacion: 'comprobar' })).status, 404);
    }
});

function laboratorio(opciones = {}) {
    const llamadas = [];
    const estado = { deseadas: 0, activas: 0, pendientes: 0, responde: false, consultasWeb: 0 };
    const operar = crearMandoDemo({
        titular, arn,
        verificar: async csrf => csrf === 'ensayo' ? { ok: true, data: titular } : { ok: false, status: 403 },
        llamar: async args => {
            llamadas.push(args);
            if (args[0] === 'update-service') {
                estado.deseadas = Number(args[6]);
                if (estado.perderRespuesta) throw new Error('Respuesta perdida en el ensayo');
                return arn;
            }
            return { fallos: [], servicios: [[cluster, arn, 'ACTIVE', estado.deseadas, estado.activas, estado.pendientes]] };
        },
        salud: async () => {
            estado.consultasWeb++;
            if (!estado.responde) throw new Error('Sin respuesta');
            return true;
        },
        ...opciones
    });
    return {
        estado, llamadas,
        pedir: (operacion, extra) => operar({ csrf: 'ensayo', operacion, ...extra })
    };
}

test('solo se ajusta la demo, se comprueba su web y se espera la retirada de la tarea', async () => {
    const { estado, llamadas, pedir } = laboratorio();
    const apagada = await pedir('comprobar');
    assert.equal(apagada.data.estado, 'apagada');
    assert.equal(apagada.data.puedeEncender, true);
    assert.equal(apagada.data.puedeApagar, false);
    const inicio = await pedir('encender');
    assert.equal(inicio.data.estado, 'iniciando');
    assert.equal(inicio.data.puedeEncender, false);
    assert.equal(inicio.data.puedeApagar, false);
    estado.pendientes = 1;
    assert.equal((await pedir('comprobar')).data.estado, 'iniciando');
    assert.equal((await pedir('encender')).status, 409);
    assert.equal((await pedir('apagar')).status, 409);
    assert.equal(estado.consultasWeb, 0);
    estado.pendientes = 0;
    estado.activas = 1;
    const sinWeb = await pedir('comprobar');
    assert.equal(sinWeb.data.estado, 'incierta');
    assert.equal(sinWeb.data.puedeApagar, true);
    estado.responde = true;
    const disponible = await pedir('comprobar');
    assert.equal(disponible.data.estado, 'disponible');
    assert.ok(Number.isFinite(Date.parse(disponible.data.instante)));
    const parada = await pedir('apagar');
    assert.equal(parada.data.estado, 'apagando');
    assert.equal(parada.data.puedeEncender, false);
    assert.equal(parada.data.puedeApagar, false);
    assert.equal((await pedir('apagar')).status, 409);
    assert.equal((await pedir('encender')).status, 409);
    estado.activas = 0;
    assert.equal((await pedir('comprobar')).data.estado, 'apagada');
    assert.equal(estado.consultasWeb, 2);
    assert.deepEqual(llamadas.filter(a => a[0] !== 'describe-services'), ['1', '0'].map(n =>
        ['update-service', '--cluster', cluster, '--service', arn, '--desired-count', n, '--query', 'service.serviceArn']));
    for (const args of llamadas.filter(a => a[0] === 'describe-services')) {
        assert.deepEqual(args.slice(0, 5), ['describe-services', '--cluster', cluster, '--services', arn]);
    }
});

test('una respuesta perdida no confirma el cambio ni lo reenvía', async () => {
    for (const operacion of ['encender', 'apagar']) {
        const { estado, llamadas, pedir } = laboratorio();
        if (operacion === 'apagar') estado.deseadas = estado.activas = 1;
        estado.perderRespuesta = true;
        assert.deepEqual(await pedir(operacion), { ok: false, status: 503 });
        assert.equal((await pedir('comprobar')).data.estado, operacion === 'encender' ? 'iniciando' : 'apagando');
        assert.equal(llamadas.filter(a => a[0] === 'update-service').length, 1);
    }
});

test('la tarea estable se puede apagar aunque la web no responda', async () => {
    const { estado, pedir } = laboratorio();
    estado.activas = estado.deseadas = 1;
    const { data } = await pedir('comprobar');
    assert.equal(data.estado, 'incierta');
    assert.equal(data.puedeApagar, true);
    assert.equal((await pedir('apagar')).data.estado, 'apagando');
    assert.equal(estado.deseadas, 0);
});

test('dos solicitudes simultáneas se autorizan por separado y solo una puede escribir', async () => {
    let autorizaciones = 0;
    const { pedir, llamadas } = laboratorio({ verificar: async () => {
        autorizaciones++;
        return { ok: true, data: titular };
    } });
    const resultados = await Promise.all([pedir('encender'), pedir('encender')]);
    assert.equal(autorizaciones, 2);
    assert.deepEqual(resultados.map(r => r.status).sort(), [200, 409]);
    assert.equal(llamadas.filter(a => a[0] === 'update-service').length, 1);
});

test('solo se cambia desde el estado de partida estable, aunque se envíe la orden directamente', async () => {
    for (const [deseadas, activas, pendientes, operacion] of [
        [0, 0, 0, 'apagar'], [1, 1, 0, 'encender'],
        [1, 0, 0, 'apagar'], [1, 1, 1, 'apagar'], [0, 0, 1, 'encender'], [0, 1, 0, 'apagar']
    ]) {
        const { pedir, llamadas, estado } = laboratorio();
        Object.assign(estado, { deseadas, activas, pendientes });
        assert.equal((await pedir(operacion)).status, 409);
        assert.deepEqual(llamadas.map(a => a[0]), ['describe-services']);
    }
});

test('se exige la confirmación del ARN y una lectura posterior con la cantidad solicitada', async () => {
    for (const respuesta of [web, arn]) {
        const comandos = [];
        const { pedir } = laboratorio({ llamar: async ([cmd]) => {
            comandos.push(cmd);
            if (cmd === 'update-service') return respuesta;
            return { fallos: [], servicios: [[cluster, arn, 'ACTIVE', 0, 0, 0]] };
        } });
        assert.deepEqual(await pedir('encender'), { ok: false, status: 503 });
        assert.deepEqual(comandos, respuesta === web ? ['describe-services', 'update-service'] :
            ['describe-services', 'update-service', 'describe-services']);
    }
});

test('ni el destino, ni la configuración, ni la cantidad proceden de la solicitud', async () => {
    const { llamadas, pedir } = laboratorio();
    for (const extra of [
        { service: web }, { arn }, { cluster }, { region: 'otra' }, { url: 'https://otro.invalid' },
        { desiredCount: 2 }, { operacion: 'stop-task' }, { titular }, { operacion: ['apagar'] },
        { servicio: web }, { cantidad: 0 }, { operacion: { operacion: 'apagar', arn: web } }
    ]) assert.equal((await pedir('encender', extra)).status, 400);
    assert.deepEqual(llamadas, []);
});

test('CSRF, sesión, titular y destino se comprueban antes de acceder al servicio', async () => {
    for (const operacion of ['encender', 'comprobar', 'apagar']) {
        const sinCsrf = laboratorio();
        assert.equal((await sinCsrf.pedir(operacion, { csrf: 'invalido' })).status, 403);
        assert.deepEqual(sinCsrf.llamadas, []);
        for (const opciones of [
            { verificar: async () => ({ ok: false, status: 401 }) },
            { verificar: async () => ({ ok: false, status: 403 }) },
            { verificar: async () => ({ ok: true, data: 'otro' }) },
            { titular: undefined }, { arn: undefined }, { arn: web }, { arn: arn + '*' },
            { arn: arn.replace('us-east-2', 'us-east-1') }, { arn: arn.replace('195920580707', '000000000000') }
        ]) {
            const { llamadas, pedir } = laboratorio(opciones);
            assert.equal((await pedir(operacion)).ok, false);
            assert.deepEqual(llamadas, []);
        }
    }
});

test('una lectura incoherente o fallida impide escribir y no indica apagada', async () => {
    const fila = [cluster, arn, 'ACTIVE', 0, 0, 0];
    for (const respuesta of [
        null, { servicios: [] }, { fallos: [{}], servicios: [fila] }, { fallos: '', servicios: [fila] },
        { fallos: [], servicios: [fila, fila] }, { fallos: [], servicios: [[cluster, web, 'ACTIVE', 0, 0, 0]] },
        { fallos: [], servicios: [['otro', arn, 'ACTIVE', 0, 0, 0]] },
        { fallos: [], servicios: [[cluster, arn, 'ACTIVE', 0, null, 0]] },
        { fallos: [], servicios: [[cluster, arn, 'ACTIVE', 2, 0, 0]] },
        { fallos: [], servicios: [[cluster, arn, 'DRAINING', 0, 0, 0]] }
    ]) {
        const comandos = [];
        const { pedir } = laboratorio({ llamar: async ([cmd]) => { comandos.push(cmd); return respuesta; } });
        assert.deepEqual(await pedir('encender'), { ok: false, status: 503 });
        assert.deepEqual(comandos, ['describe-services']);
    }
});

test('la plantilla fija los prefijos del clúster y de la demo y solo permite dos operaciones', () => {
    assert.equal(permisos.Statement.length, 1);
    const [regla] = permisos.Statement;
    assert.equal(regla.Effect, 'Allow');
    assert.deepEqual(regla.Action, ['ecs:DescribeServices', 'ecs:UpdateService']);
    assert.equal(regla.Resource.replace('<SufijoCluster>', 'ABCD1234-ensayo').replace('<SufijoDemo>', 'ABCD1234-ensayo'), arn);
});
