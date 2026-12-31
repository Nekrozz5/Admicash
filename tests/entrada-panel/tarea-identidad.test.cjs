// Comprobación local. El CDK lee la plantilla sin desplegarla ni resolver un proyecto.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { Script } = require('node:vm');
const { App, Stack } = require('aws-cdk-lib');
const { CfnInclude } = require('aws-cdk-lib/cloudformation-include');
const { Template } = require('aws-cdk-lib/assertions');

const archivo = 'deploy/panel/tarea-identidad.json';
const plantilla = JSON.parse(readFileSync(archivo, 'utf8'));
const recursos = plantilla.Resources;
const secretos = ['Config', 'Tunel'];
const tarea = recursos.Definicion.Properties;
const [inicio, panel, conector] = tarea.ContainerDefinitions;
const ref = Ref => ({ Ref });

test('CDK carga los cinco recursos y conserva las dependencias sin publicar', t => {
    const outdir = mkdtempSync(join(tmpdir(), 'entrada-cdk-'));
    t.after(() => rmSync(outdir, { recursive: true, force: true }));
    const app = new App({ autoSynth: false, outdir, analyticsReporting: false });
    const stack = new Stack(app, 'Ensayo');
    new CfnInclude(stack, 'Identidad', { templateFile: archivo });
    const sintetizada = Template.fromStack(stack).toJSON();
    const tipos = {
        Config: 'AWS::SecretsManager::Secret', Tunel: 'AWS::SecretsManager::Secret',
        Salida: 'AWS::EC2::SecurityGroup', Ejecucion: 'AWS::IAM::Role', Definicion: 'AWS::ECS::TaskDefinition'
    };
    for (const original of [plantilla, sintetizada]) {
        assert.deepEqual(Object.fromEntries(Object.entries(original.Resources)
            .map(([nombre, r]) => [nombre, r.Type])), tipos);
        assert.equal(original.Outputs, undefined);
    }
    assert.deepEqual(sintetizada.Resources.Definicion.Properties.ContainerDefinitions.map(c => c.Name),
        ['Preparar', 'Panel', 'Conector']);
    assert.deepEqual(Object.keys(plantilla.Parameters).sort(), ['CaPublicaDer', 'Vpc']);
    assert.equal(plantilla.Parameters.Vpc.Type, 'AWS::EC2::VPC::Id');
    assert.equal(plantilla.Parameters.CaPublicaDer.Default, undefined);
    assert.equal(plantilla.Parameters.CaPublicaDer.AllowedPattern, '[A-Za-z0-9+/]+={0,2}');
});

test('la imagen de identidad coincide con el publicador y queda limitada a Ohio', () => {
    const publicacion = readFileSync('deploy/panel/publicacion.sh', 'utf8');
    const id = publicacion.match(/^readonly IDENTIDAD_ID=(sha256:[a-f0-9]{64})$/m)[1];
    assert.deepEqual(plantilla.Mappings.Regiones, { 'us-east-2': { Paquete: 'programa-cajas@' + id } });
    const imagen = { 'Fn::Sub': [
        '${AWS::AccountId}.dkr.ecr.${AWS::Region}.${AWS::URLSuffix}/${Paquete}',
        { Paquete: { 'Fn::FindInMap': ['Regiones', ref('AWS::Region'), 'Paquete'] } }
    ] };
    assert.deepEqual(inicio.Image, imagen);
    assert.deepEqual(panel.Image, imagen);
    assert.equal(conector.Image, 'cloudflare/cloudflared@sha256:55c7e3e8d89d5e8d20b75a82f3602cbf98e06db406e73e282073cfdc5a9a3af6');
    assert.deepEqual(tarea.RequiresCompatibilities, ['FARGATE']);
    assert.deepEqual(tarea.RuntimePlatform, { CpuArchitecture: 'X86_64', OperatingSystemFamily: 'LINUX' });
    assert.deepEqual([tarea.Cpu, tarea.Memory], ['512', '2048']);
});

test('grupo sin entradas y solo salidas HTTPS y de túnel, sin puertos publicados', () => {
    const grupo = recursos.Salida.Properties;
    assert.equal(grupo.SecurityGroupIngress, undefined);
    assert.deepEqual(grupo.VpcId, ref('Vpc'));
    assert.deepEqual(grupo.SecurityGroupEgress, [['tcp', 443], ['tcp', 7844], ['udp', 7844]]
        .map(([IpProtocol, puerto]) => ({ IpProtocol, FromPort: puerto, ToPort: puerto, CidrIp: '0.0.0.0/0' })));
    assert.equal(tarea.NetworkMode, 'awsvpc');
    assert.equal(tarea.PidMode, undefined);
    for (const c of tarea.ContainerDefinitions) {
        assert.equal(c.ReadonlyRootFilesystem, true);
        assert.deepEqual(c.LinuxParameters.Capabilities, { Drop: ['ALL'] });
        for (const campo of ['Privileged', 'PortMappings', 'VolumesFrom', 'LogConfiguration', 'EnvironmentFiles']) {
            assert.equal(c[campo], undefined, campo);
        }
    }
});

test('rol exclusivo de ejecución con lectura de dos secretos y una sola procedencia', () => {
    assert.equal(tarea.TaskRoleArn, undefined);
    assert.deepEqual(tarea.ExecutionRoleArn, { 'Fn::GetAtt': ['Ejecucion', 'Arn'] });
    const rol = recursos.Ejecucion.Properties;
    assert.deepEqual(Object.keys(rol).sort(), ['AssumeRolePolicyDocument', 'Policies']);
    assert.deepEqual(rol.AssumeRolePolicyDocument.Statement, [{
        Effect: 'Allow', Principal: { Service: 'ecs-tasks.amazonaws.com' }, Action: 'sts:AssumeRole',
        Condition: {
            StringEquals: { 'aws:SourceAccount': ref('AWS::AccountId') },
            ArnLike: { 'aws:SourceArn': { 'Fn::Sub': 'arn:${AWS::Partition}:ecs:${AWS::Region}:${AWS::AccountId}:*' } }
        }
    }]);
    assert.equal(rol.Policies.length, 1);
    assert.deepEqual(rol.Policies[0].PolicyDocument.Statement, [
        { Effect: 'Allow', Action: 'ecr:GetAuthorizationToken', Resource: '*' },
        {
            Effect: 'Allow', Action: ['ecr:BatchGetImage', 'ecr:GetDownloadUrlForLayer', 'ecr:BatchCheckLayerAvailability'],
            Resource: { 'Fn::Sub': 'arn:${AWS::Partition}:ecr:${AWS::Region}:${AWS::AccountId}:repository/programa-cajas' }
        },
        { Effect: 'Allow', Action: 'secretsmanager:GetSecretValue', Resource: secretos.map(ref) }
    ]);
});

test('ningún secreto inicial y cada contenedor recibe solo lo necesario', () => {
    for (const nombre of secretos) {
        const recurso = recursos[nombre];
        assert.equal(recurso.DeletionPolicy, 'Delete');
        assert.equal(recurso.UpdateReplacePolicy, 'Delete');
        assert.deepEqual(recurso.Properties, {
            Name: { 'Fn::Sub': '${AWS::StackName}/' + (nombre === 'Config' ? 'identidad' : 'tunel') }
        });
    }
    assert.equal(inicio.Secrets, undefined);
    assert.deepEqual(inicio.Environment, [{ Name: 'CA_DER', Value: ref('CaPublicaDer') }]);
    assert.equal(panel.Environment, undefined);
    assert.equal(conector.Environment, undefined);
    assert.deepEqual(panel.Secrets, [{ Name: 'PANEL_ENSAYO', ValueFrom: ref('Config') }]);
    assert.deepEqual(conector.Secrets, [{ Name: 'TUNNEL_TOKEN', ValueFrom: ref('Tunel') }]);
    assert.equal(panel.Command, undefined);
    assert.equal(panel.EntryPoint, undefined);
});

test('el conector solo monta el certificado público y espera la comprobación HTTPS', () => {
    assert.deepEqual(tarea.Volumes, [{ Name: 'Trabajo' }, { Name: 'Confianza' }]);
    assert.deepEqual(inicio.MountPoints, [
        { SourceVolume: 'Trabajo', ContainerPath: '/trabajo', ReadOnly: false },
        { SourceVolume: 'Confianza', ContainerPath: '/confianza', ReadOnly: false }
    ]);
    const confianza = { SourceVolume: 'Confianza', ContainerPath: '/confianza', ReadOnly: true };
    assert.deepEqual(panel.MountPoints, [{ SourceVolume: 'Trabajo', ContainerPath: '/tmp', ReadOnly: false }, confianza]);
    assert.deepEqual(conector.MountPoints, [confianza]);
    assert.deepEqual([inicio.Essential, panel.Essential, conector.Essential], [false, true, true]);
    assert.deepEqual([inicio.User, panel.User], ['0:0', '70:70']);
    assert.deepEqual(panel.DependsOn, [{ ContainerName: 'Preparar', Condition: 'SUCCESS' }]);
    assert.deepEqual(conector.DependsOn, [{ ContainerName: 'Panel', Condition: 'HEALTHY' }]);
    assert.deepEqual(conector.Command, ['tunnel', '--no-autoupdate', '--metrics', '127.0.0.1:20241', 'run']);
    assert.deepEqual(conector.HealthCheck.Command, ['CMD', 'cloudflared', 'tunnel', '--metrics', '127.0.0.1:20241', 'ready']);
});

test('los dos programas internos tienen sintaxis válida y exigen certificado y denegación', () => {
    // Analizar la sintaxis sin ejecutar los programas de la plantilla.
    function programa(valor) {
        const [separador, lineas] = valor['Fn::Join'];
        const texto = lineas.join(separador);
        new Script(texto);
        return texto;
    }
    assert.deepEqual(inicio.EntryPoint, ['/usr/local/bin/node', '-e']);
    assert.equal(inicio.Command.length, 1);
    const preparar = programa(inicio.Command[0]);
    assert.match(preparar, /!ca\.ca .* !ca\.verify\(ca\.publicKey\)/);
    assert.match(preparar, /writeFileSync\('\/confianza\/ca\.pem', ca\.toString\(\)/);
    assert.deepEqual(panel.HealthCheck.Command.slice(0, 3), ['CMD', '/usr/local/bin/node', '-e']);
    const salud = programa(panel.HealthCheck.Command[3]);
    for (const requisito of ["'/confianza/ca.pem'", "'panel.admicash.com'", "'127.0.0.1'", '8443',
        'servername:host', 'rejectUnauthorized:true', "'/plataforma'", "res.statusCode === 403"]) {
        assert.ok(salud.includes(requisito), requisito);
    }
    assert.doesNotMatch(salud, /rejectUnauthorized:\s*false|cf-access-jwt-assertion/i);
});
