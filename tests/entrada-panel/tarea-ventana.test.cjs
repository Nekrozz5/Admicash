'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { nuevaApertura, leerApertura, configurarPanel } = require('../../deploy/panel/ventana.cjs');
const { Parameters, Conditions, Resources, Outputs } = require('../../deploy/panel/tarea-ventana.json');
const tarea = Resources.Ventana.Properties;
const [preparar, respaldo, panel, conector] = tarea.ContainerDefinitions;
const ref = Ref => ({ Ref });
const inicio = 1800000000;

test('Cada tarea fija un solo plazo. El arranque tardío consume tiempo y nunca renueva la autorización', () => {
    const primera = nuevaApertura(inicio);
    assert.deepEqual(primera, { inicio, vence: inicio + 1680, respaldo: inicio + 1740, limite: inicio + 1800 });
    const segunda = nuevaApertura(inicio + 4000);
    assert.equal(segunda.vence, primera.vence + 4000);
    assert.deepEqual(nuevaApertura(inicio, String(inicio + 3600)), primera);
    const corta = nuevaApertura(inicio, String(inicio + 600));
    assert.equal(corta.vence, inicio + 480);
    assert.equal(corta.respaldo, inicio + 540);
    const texto = JSON.stringify({ inicio, limite: corta.limite });
    for (const ahora of [inicio, inicio + 40, corta.vence - 1]) {
        assert.deepEqual(leerApertura(texto, ahora * 1000), corta);
    }
    for (const ahora of [inicio - 1, corta.vence, corta.limite]) {
        assert.throws(() => leerApertura(texto, ahora * 1000));
    }
    for (const tope of [null, '', '0', 'nan', '1e9', ' 1800000900', '1800000900.5', inicio, String(inicio + 120)]) {
        assert.throws(() => nuevaApertura(inicio, tope));
    }
    for (const datos of [{}, { inicio }, { inicio, limite: inicio + 1801 }, { inicio, limite: '1800000900' }]) {
        assert.throws(() => leerApertura(JSON.stringify(datos), inicio * 1000));
    }
});

test('La misma configuración e inventario sirven dos veces sin guardar vencimientos ni token del túnel', () => {
    const inventario = { host: 'control.admicash.test', titular: 't', cafeteria: 'a', tresaromas: 'b',
        archivo: 'c', huella: 'h' };
    const datos = { acceso: { equipo: 'ensayo', audiencia: 'local', titular: 'local@example.invalid' },
        tls: { ca: 'prueba', certificado: 'prueba', clave: 'prueba' }, url: 'local',
        claves: { PANEL_SESSION_KEY: 'sesion', PANEL_TOTP_KEY_V1: 'factor' } };
    const abrir = (config, referencia, instante) => configurarPanel(JSON.stringify(config),
        JSON.stringify(referencia), nuevaApertura(instante).vence);
    const a = abrir(datos, inventario, inicio);
    const b = abrir(datos, inventario, inicio + 3600);
    assert.notEqual(a.vence, b.vence);
    assert.deepEqual({ ...a, vence: b.vence }, b);
    for (const extra of [{ vence: inicio + 200 }, { token: 'prueba' }, { contrato: inventario }]) {
        assert.throws(() => abrir({ ...datos, ...extra }, inventario, inicio));
        assert.throws(() => abrir(datos, { ...inventario, ...extra }, inicio));
    }
    assert.throws(() => abrir({ ...datos, acceso: { ...datos.acceso, jwks: {} } }, inventario, inicio));
    assert.throws(() => abrir({ ...datos, claves: {} }, inventario, inicio));
});

test('La definición no inicia tareas, crea secretos ni instala rutas o permisos del POS', () => {
    assert.deepEqual(Object.values(Resources).map(r => r.Type).sort(),
        ['AWS::EC2::SecurityGroup', 'AWS::ECS::TaskDefinition', 'AWS::IAM::Role']);
    assert.ok([...Object.values(Resources), ...Object.values(Outputs)].every(r => r.Condition === 'Ohio'));
    assert.deepEqual(Conditions.Ohio['Fn::And'], [
        { 'Fn::Equals': [ref('AWS::Region'), 'us-east-2'] },
        { 'Fn::Equals': [ref('AWS::AccountId'), '195920580707'] }
    ]);
    assert.deepEqual(Parameters.CosteFijoAdicionalUSD.AllowedValues, [0]);
    assert.ok(Object.values(Parameters).every(p => !('Default' in p)));
    assert.deepEqual(Object.keys(Outputs).sort(), ['Definicion', 'GrupoExclusivo']);
    const grupo = Resources.Salida.Properties;
    assert.equal(grupo.SecurityGroupIngress, undefined);
    assert.deepEqual(grupo.SecurityGroupEgress, [
        { IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432, DestinationSecurityGroupId: ref('GrupoControl') },
        ...[['tcp', 443], ['tcp', 7844], ['udp', 7844]].map(([IpProtocol, puerto]) =>
            ({ IpProtocol, FromPort: puerto, ToPort: puerto, CidrIp: '0.0.0.0/0' }))
    ]);
    assert.deepEqual(tarea.RequiresCompatibilities, ['FARGATE']);
    assert.equal(tarea.NetworkMode, 'awsvpc');
    assert.equal(tarea.TaskRoleArn, undefined);
    assert.deepEqual(tarea.ExecutionRoleArn, { 'Fn::GetAtt': ['Ejecucion', 'Arn'] });
    assert.deepEqual(tarea.Volumes, [{ Name: 'confianza' }, { Name: 'trabajo' }]);
});

test('Solo el ejecutor lee ECR y tres referencias distintas. El conector solo recibe su token', () => {
    const rol = Resources.Ejecucion.Properties;
    const confianza = rol.AssumeRolePolicyDocument.Statement;
    assert.equal(confianza.length, 1);
    assert.deepEqual(confianza[0].Principal, { Service: 'ecs-tasks.amazonaws.com' });
    assert.equal(confianza[0].Condition.StringEquals['aws:SourceAccount'], '195920580707');
    assert.equal(rol.ManagedPolicyArns, undefined);
    assert.equal(rol.Policies.length, 1);
    const arns = ['InventarioArn', 'ConfiguracionArn', 'ConectorArn'];
    assert.deepEqual(rol.Policies[0].PolicyDocument.Statement, [
        { Effect: 'Allow', Action: 'ecr:GetAuthorizationToken', Resource: '*' },
        { Effect: 'Allow', Action: ['ecr:BatchGetImage', 'ecr:GetDownloadUrlForLayer', 'ecr:BatchCheckLayerAvailability'],
            Resource: 'arn:aws:ecr:us-east-2:195920580707:repository/programa-cajas' },
        { Effect: 'Allow', Action: 'secretsmanager:GetSecretValue', Resource: arns.map(ref) }
    ]);
    for (const nombre of arns) {
        assert.equal(Parameters[nombre].AllowedPattern, 'arn:aws:secretsmanager:us-east-2:195920580707:secret:' +
            'programa-cajas/dev/panel/' + nombre.slice(0, -3).toLowerCase() + '-[A-Za-z0-9]{6}');
    }
    assert.deepEqual(panel.Secrets, [
        { Name: 'PANEL_INVENTARIO', ValueFrom: ref('InventarioArn') },
        { Name: 'PANEL_VENTANA', ValueFrom: ref('ConfiguracionArn') }
    ]);
    assert.deepEqual(panel.Environment, [{ Name: 'PANEL_HABILITADO', Value: 'false' }]);
    assert.deepEqual(conector.Secrets, [{ Name: 'TUNNEL_TOKEN', ValueFrom: ref('ConectorArn') }]);
    assert.deepEqual(preparar.Environment, [{ Name: 'CA_PUBLICA_DER', Value: ref('CaPublicaDer') }]);
    assert.equal(preparar.Secrets, undefined);
    assert.equal(respaldo.Secrets, undefined);
    assert.equal(respaldo.Environment, undefined);
    assert.equal(conector.Environment, undefined);
});

test('Sin reinicios. El conector espera la comprobación del panel y no comparte su directorio privado', () => {
    const docker = readFileSync(__dirname + '/../../deploy/panel/Dockerfile.ventana', 'utf8');
    assert.match(docker, /^STOPSIGNAL SIGTERM$/m);
    assert.match(docker, /^ENTRYPOINT \["\/usr\/local\/bin\/node","deploy\/panel\/ventana.cjs"\]$/m);
    assert.deepEqual(tarea.ContainerDefinitions.map(c => c.Name), ['Preparar', 'Respaldo', 'Panel', 'Conector']);
    for (const c of tarea.ContainerDefinitions) {
        assert.equal(c.Essential, c !== preparar);
        assert.equal(c.RestartPolicy.Enabled, false);
        assert.equal(c.ReadonlyRootFilesystem, true);
        assert.equal(c.User === '0', c === preparar);
        assert.deepEqual(c.LinuxParameters.Capabilities, { Drop: ['ALL'] });
        assert.equal(c.PortMappings, undefined);
        assert.equal(c.EntryPoint, undefined);
        assert.equal(c.LogConfiguration, undefined);
        assert.equal(c.StopTimeout, 10);
        assert.equal(c.Image['Fn::Sub'], c === conector ? 'cloudflare/cloudflared@${DigestConector}'
            : '195920580707.dkr.ecr.us-east-2.amazonaws.com/programa-cajas@${DigestPanel}');
        assert.deepEqual(c.MountPoints.find(m => m.SourceVolume === 'confianza'),
            { SourceVolume: 'confianza', ContainerPath: '/confianza', ReadOnly: c !== preparar });
    }
    assert.equal(respaldo.MountPoints.length, 1);
    assert.equal(conector.MountPoints.length, 1);
    assert.deepEqual(panel.MountPoints.find(m => m.SourceVolume === 'trabajo'),
        { SourceVolume: 'trabajo', ContainerPath: '/tmp', ReadOnly: false });
    assert.deepEqual(preparar.Command, ['--preparar']);
    assert.deepEqual(respaldo.Command, ['--respaldo']);
    assert.deepEqual(respaldo.DependsOn, [{ ContainerName: 'Preparar', Condition: 'SUCCESS' }]);
    assert.deepEqual(panel.DependsOn, [{ ContainerName: 'Respaldo', Condition: 'START' }]);
    assert.equal(panel.Command, undefined);
    assert.deepEqual(panel.HealthCheck.Command, ['CMD', '/usr/local/bin/node', 'deploy/panel/ventana.cjs', '--salud']);
    assert.deepEqual(conector.DependsOn, [{ ContainerName: 'Panel', Condition: 'HEALTHY' }]);
    assert.deepEqual(conector.Command, ['tunnel', '--no-autoupdate', 'run']);
});

test('El temporizador de respaldo sale en otro proceso sin depender de una señal del panel', async () => {
    const modulo = require.resolve('../../deploy/panel/ventana.cjs');
    const hijo = spawn(process.execPath, ['-e',
        'require(process.argv[1]).esperarRespaldo(Date.now() / 1000 + 0.25)', modulo],
    { env: {}, stdio: 'ignore', timeout: 3000 });
    const antes = performance.now();
    assert.deepEqual(await once(hijo, 'exit'), [0, null]);
    assert.ok(performance.now() - antes >= 240);
});
