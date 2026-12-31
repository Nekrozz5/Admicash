'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { plantilla } = require('../../deploy/continuidad/vigilancia-d08.cjs');
const { avisos } = require('../../deploy/continuidad/avisos-d08.cjs');

const proyecto = '1'.repeat(12);
const { Resources: r, Parameters: p, Conditions: condiciones } = plantilla(proyecto);
const tarea = r.Vigilante.Properties;
const contenedor = tarea.ContainerDefinitions[0];
const permisos = rol => r[rol].Properties.Policies[0].PolicyDocument.Statement;

test('D08 · el canal separado solo entrega a la cola privada de Ohio', () => {
    assert.throws(() => avisos(''));
    const { Conditions, Resources: a } = avisos(proyecto);
    assert.deepEqual(Conditions.Destino, condiciones.Destino);
    assert.ok(Object.values(a).every(x => x.Condition === 'Destino'));
    assert.equal(a.Clave.Properties.MultiRegion, false);
    assert.equal(a.Clave.Properties.EnableKeyRotation, true);
    const clave = a.Clave.Properties.KeyPolicy.Statement[1];
    assert.deepEqual(clave.Principal, { Service: 'cloudwatch.amazonaws.com' });
    assert.equal(clave.Condition.StringEquals['kms:EncryptionContext:aws:sns:topicArn'],
        'arn:aws:sns:us-east-2:' + proyecto + ':' + a.Tema.Properties.TopicName);
    assert.deepEqual(a.Tema.Properties.KmsMasterKeyId, { 'Fn::GetAtt': ['Clave', 'Arn'] });
    const [sinTls, emitir] = a.Publicacion.Properties.PolicyDocument.Statement;
    for (const recurso of [a.Publicacion, a.Entrega]) {
        const ids = recurso.Properties.PolicyDocument.Statement.map(regla => regla.Sid);
        assert.ok(ids.every(id => typeof id === 'string' && /^[a-zA-Z0-9]+$/.test(id)));
        assert.equal(new Set(ids).size, ids.length);
    }
    assert.equal(sinTls.Effect, 'Deny');
    assert.deepEqual(sinTls.Action, ['sns:Publish', 'sns:Subscribe']);
    assert.equal(emitir.Condition.StringEquals['aws:SourceAccount'], proyecto);
    assert.equal(emitir.Condition.ArnLike['aws:SourceArn'],
        'arn:aws:cloudwatch:us-east-2:' + proyecto + ':alarm:ProgramaCajasD08Vigilancia-*');
    assert.equal(emitir.Action, 'sns:Publish');
    assert.equal(a.Cola.Properties.SqsManagedSseEnabled, true);
    assert.deepEqual(a.Suscripcion.Properties, {
        TopicArn: { Ref: 'Tema' }, Protocol: 'sqs', Endpoint: { 'Fn::GetAtt': ['Cola', 'Arn'] }
    });
    const entrega = a.Entrega.Properties.PolicyDocument.Statement[1];
    assert.deepEqual(entrega.Principal, { Service: 'sns.amazonaws.com' });
    assert.deepEqual(entrega.Condition.ArnEquals['aws:SourceArn'], { Ref: 'Tema' });
    const cli = spawnSync('bash', ['deploy/aws-dev.sh', 'vigilancia', 'avisos'],
        { encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.equal(cli.status, 0, cli.stderr);
    assert.equal(JSON.parse(cli.stdout).Resources.Suscripcion.Properties.Protocol, 'sqs');
});

test('D08 · el generador no instala recursos, ni acepta órdenes de despliegue', () => {
    for (const id of ['', 1, 'x'.repeat(12), proyecto + '0']) assert.throws(() => plantilla(id));
    const ejecutar = (...args) => spawnSync('bash', ['deploy/aws-dev.sh', 'vigilancia', ...args],
        { encoding: 'utf8', env: { PATH: process.env.PATH } });
    for (const args of [[], ['deploy'], ['plantilla', '--apply']]) {
        assert.notEqual(ejecutar(...args).status, 0);
    }
    const salida = ejecutar('plantilla');
    assert.equal(salida.status, 0, salida.stderr);
    const producida = JSON.parse(salida.stdout);
    assert.equal(producida.Parameters.Estado.Default, 'apagado');
    assert.equal(producida.Resources.Servicio.Properties.DesiredCount['Fn::If'][2], 0);
    assert.doesNotMatch(Object.values(r).map(x => x.Type).join('\n'),
        /::(DBInstance|Bucket|Secret|Subscription|Topic|LoadBalancer)$/m);
});

test('D08 · una tarea como máximo, sin puerto publicado y con r5 por manifiesto', () => {
    assert.deepEqual(condiciones.Destino['Fn::And'].slice(0, 2), [
        { 'Fn::Equals': [{ Ref: 'AWS::Region' }, 'us-east-2'] },
        { 'Fn::Equals': [{ Ref: 'AWS::AccountId' }, proyecto] }
    ]);
    assert.equal(p.Estado.Default, 'apagado');
    assert.deepEqual(r.Servicio.Properties.DesiredCount, { 'Fn::If': ['Activo', 1, 0] });
    assert.equal(r.Servicio.Properties.DeploymentConfiguration.MaximumPercent, 100);
    assert.equal(r.Servicio.Properties.DeploymentConfiguration.MinimumHealthyPercent, 0);
    assert.equal(r.Servicio.Properties.EnableExecuteCommand, false);
    assert.equal(tarea.ContainerDefinitions.length, 1);
    assert.equal(contenedor.PortMappings, undefined);
    assert.equal(contenedor.Image, proyecto + '.dkr.ecr.us-east-2.amazonaws.com/programa-cajas@' +
        'sha256:739bce70a28194eedc525876a881b7e95b0eab1ca8a909b28a07edf978bc9e4d');
    assert.deepEqual(contenedor.Command, ['node', 'scripts/backup-postgres.js', '--vigilar-actividad']);
    assert.equal(contenedor.StopTimeout, 120);
});

test('D08 · el estado privado sobrevive a la tarea y nunca comparte los temporales', () => {
    const env = Object.fromEntries(contenedor.Environment.map(e => [e.Name, e.Value]));
    assert.equal(env.BACKUP_DIR, '/app/backups');
    assert.equal(env.BACKUP_STATE_DIR, '/estado-d08');
    assert.deepEqual(contenedor.MountPoints, [
        { SourceVolume: 'estado', ContainerPath: env.BACKUP_STATE_DIR, ReadOnly: false }
    ]);
    assert.equal(tarea.Volumes.length, 1);
    const efs = tarea.Volumes[0].EFSVolumeConfiguration;
    assert.equal(efs.TransitEncryption, 'ENABLED');
    assert.deepEqual(efs.AuthorizationConfig, { AccessPointId: { Ref: 'Acceso' }, IAM: 'ENABLED' });
    assert.equal(r.EstadoPrivado.Properties.Encrypted, true);
    assert.equal(r.EstadoPrivado.DeletionPolicy, 'Retain');
    assert.equal(r.EstadoPrivado.UpdateReplacePolicy, 'Retain');
    const { OwnerUid, OwnerGid, Permissions } = r.Acceso.Properties.RootDirectory.CreationInfo;
    assert.equal(OwnerUid + ':' + OwnerGid, contenedor.User);
    assert.equal(Permissions, '700');
    assert.equal(r.EntradaNfs.Properties.FromPort, 2049);
    assert.equal(r.EntradaNfs.Properties.ToPort, 2049);
    assert.deepEqual(r.EntradaNfs.Properties.SourceSecurityGroupId, { Ref: 'ClienteNfs' });
    for (const n of ['EntradaNfs', 'DestinoA', 'DestinoB', 'Montaje']) assert.ok(r.Servicio.DependsOn.includes(n));
});

test('D08 · roles separados y escritura solo en los tres prefijos de mantenimiento', () => {
    assert.notDeepEqual(tarea.ExecutionRoleArn, tarea.TaskRoleArn);
    assert.deepEqual(permisos('Respaldo').map(q => q.Action), ['secretsmanager:GetSecretValue', 's3:PutObject']);
    const s3 = permisos('Respaldo')[1];
    const objeto = id => 'arn:aws:s3:::programa-cajas-dev-tenant-backups-' + proyecto +
        '/' + id + '/caja-backup-' + id + '-*.dump';
    assert.deepEqual(s3.Resource, [objeto('cafeteria'), objeto('tresaromas'),
        { 'Fn::Sub': objeto('${NegocioAdicional}') }]);
    assert.deepEqual(permisos('Respaldo')[0].Resource,
        ['SecretoCafeteria', 'SecretoTresAromas', 'SecretoAdicional'].map(Ref => ({ Ref })));
    assert.equal(s3.Condition.StringEquals['s3:x-amz-server-side-encryption'], 'AES256');
    assert.doesNotMatch(JSON.stringify(permisos('Ejecucion')), /s3:|elasticfilesystem:/);
    const acceso = r.Montaje.Properties.PolicyDocument.Statement[0];
    assert.deepEqual(acceso.Action, ['elasticfilesystem:ClientMount', 'elasticfilesystem:ClientWrite']);
    assert.deepEqual(acceso.Condition.StringEquals['elasticfilesystem:AccessPointArn'],
        { 'Fn::GetAtt': ['Acceso', 'Arn'] });
    assert.equal(acceso.Condition.Bool['aws:SecureTransport'], 'true');
    assert.deepEqual(r.Montaje.Properties.Roles, [{ Ref: 'Respaldo' }]);
});

test('D08 · sin la tercera asociación no hay valores por defecto ni permisos comodín', () => {
    const { Rules } = plantilla(proyecto);
    const reglas = Rules.Inventario.Assertions.map(a => a.Assert['Fn::Not'][0]['Fn::Equals']);
    for (const id of ['cafeteria', 'tresaromas', 'panel', 'demo', 'verificacion-rds', 'cafeteria-local-20261216']) {
        assert.ok(reglas.some(([a, b]) => a.Ref === 'NegocioAdicional' && b === id));
    }
    for (const ref of ['SecretoCafeteria', 'SecretoTresAromas']) {
        assert.ok(reglas.some(([a, b]) => a.Ref === 'SecretoAdicional' && b.Ref === ref));
    }
    const acepta = (clave, valor) => new RegExp('^' + p[clave].AllowedPattern + '$').test(valor);
    for (const key of ['NegocioAdicional', 'SecretoCafeteria', 'SecretoTresAromas', 'SecretoAdicional']) {
        assert.equal(p[key].Default, undefined);
    }
    for (const id of ['', '*', '../otro', 'mal" || $.x', 'A', 'x-', '-x', 'x'.repeat(64)]) {
        assert.equal(acepta('NegocioAdicional', id), false);
    }
    assert.equal(acepta('NegocioAdicional', 'tercero-1'), true);
    const arn = 'arn:aws:secretsmanager:us-east-2:' + proyecto + ':secret:programa-cajas/dev/tenants/otro-a1b2c3';
    assert.equal(acepta('SecretoAdicional', arn), true);
    for (const otro of [arn + '*', arn.replace('us-east-2', 'us-east-1'), arn.replace('tenants/', '')]) {
        assert.equal(acepta('SecretoAdicional', otro), false);
    }
    assert.ok(r.Servicio.DependsOn.includes('FiltroRondaAdicional'));
    assert.equal(r.AlarmaRondaAdicional.Condition, 'Activo');
    assert.equal(r.AlarmaRondaAdicional.Properties.TreatMissingData, 'breaching');
    assert.equal(r.FiltroRondaAdicional.Properties.FilterPattern['Fn::Sub'].replace('${NegocioAdicional}', 'cafeteria'),
        r.FiltroRondacafeteria.Properties.FilterPattern);
});

test('D08 · un negocio silencioso no se oculta con la actividad del otro', () => {
    for (const id of ['cafeteria', 'tresaromas']) {
        const nombre = 'Ronda' + id;
        const filtro = r['Filtro' + nombre].Properties;
        assert.ok(filtro.FilterPattern.includes('$.tenant = "' + id + '"'));
        assert.match(filtro.FilterPattern, /"ok".*"sin_cambios"/);
        const alarma = r['Alarma' + nombre];
        assert.equal(alarma.Condition, 'Activo');
        assert.equal(alarma.Properties.MetricName, filtro.MetricTransformations[0].MetricName);
        assert.equal(alarma.Properties.TreatMissingData, 'breaching');
        assert.equal(alarma.Properties.Period * alarma.Properties.EvaluationPeriods, 1200);
        assert.deepEqual(alarma.Properties.AlarmActions, [{ Ref: 'Avisos' }]);
    }
    assert.match(r.FiltroFallo.Properties.FilterPattern, /alerta_respaldo/);
    assert.equal(r.AlarmaFallo.Properties.TreatMissingData, 'notBreaching');
    assert.equal(r.AlarmaFallo.Properties.EvaluationPeriods, 1);
});
