'use strict';

// Plantilla independiente de la web y del panel. Solo síntesis local del piloto.
// r5 ensayada localmente. Verificar este mismo digest en ECR antes de activar.
const digest = 'sha256:739bce70a28194eedc525876a881b7e95b0eab1ca8a909b28a07edf978bc9e4d';
const negocios = ['cafeteria', 'tresaromas'];
const ref = Ref => ({ Ref });
const arn = id => ({ 'Fn::GetAtt': [id, 'Arn'] });
const sub = texto => ({ 'Fn::Sub': texto });
const permiso = (Action, Resource, Condition) => ({
    Effect: 'Allow', Action, Resource, ...(Condition && { Condition })
});

function plantilla(proyecto) {
    if (typeof proyecto !== 'string' || !/^\d{12}$/.test(proyecto)) throw new Error('Proyecto inválido.');
    const region = 'us-east-2';
    const base = servicio => 'arn:aws:' + servicio + ':' + region + ':' + proyecto + ':';
    const secretos = base('secretsmanager') + 'secret:programa-cajas/dev/';
    const bucket = 'programa-cajas-dev-tenant-backups-' + proyecto;
    const imagen = proyecto + '.dkr.ecr.' + region + '.amazonaws.com/programa-cajas@' + digest;
    const parametro = AllowedPattern => ({ Type: 'String', AllowedPattern });
    const tenants = secretos + 'tenants/';
    const sufijo = '-[a-zA-Z0-9]{6}';
    const Parameters = {
        Vpc: { Type: 'AWS::EC2::VPC::Id' },
        SubredA: { Type: 'AWS::EC2::Subnet::Id' }, SubredB: { Type: 'AWS::EC2::Subnet::Id' },
        GrupoAplicacion: { Type: 'AWS::EC2::SecurityGroup::Id' },
        Cluster: parametro('ProgramaCajasEcsDev-Cluster[A-Za-z0-9]+-[A-Za-z0-9]+'),
        SecretoApp: parametro(secretos + 'app-[a-zA-Z0-9]{6}'),
        SecretoRds: parametro(secretos + 'rds-master-[a-zA-Z0-9]{6}'),
        SecretoCafeteria: parametro(tenants + 'cafeteria-local-20261216' + sufijo),
        SecretoTresAromas: parametro(tenants + 'tresaromas' + sufijo),
        // La ronda de mantenimiento incluye un tercer registro. Exigir su
        // asociación exacta sin deducirla del prefijo de S3 ni del nombre.
        NegocioAdicional: parametro('[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'),
        SecretoAdicional: parametro(tenants + '[a-zA-Z0-9_-]{1,128}' + sufijo),
        Avisos: parametro(base('sns') + '[A-Za-z0-9_-]{1,256}'),
        Estado: { Type: 'String', Default: 'apagado', AllowedValues: ['apagado', 'activo'] }
    };
    const eq = (id, valor) => ({ 'Fn::Equals': [ref(id), valor] });
    const Rules = { SubredesDistintas: { Assertions: [{
        Assert: { 'Fn::Not': [eq('SubredA', ref('SubredB'))] },
        AssertDescription: 'El montaje necesita dos subredes distintas, una por zona.'
    }] }, Inventario: { Assertions: [
        ...[...negocios, 'panel', 'demo', 'verificacion-rds', 'cafeteria-local-20261216'].map(id => ({
            Assert: { 'Fn::Not': [eq('NegocioAdicional', id)] },
            AssertDescription: 'Se requiere un tercer negocio distinto y sin nombre reservado.'
        })),
        ...['SecretoCafeteria', 'SecretoTresAromas'].map(id => ({
            Assert: { 'Fn::Not': [eq('SecretoAdicional', ref(id))] },
            AssertDescription: 'El tercer negocio requiere su propia referencia.'
        }))
    ] } };
    const Conditions = {
        Destino: { 'Fn::And': [eq('AWS::Region', region), eq('AWS::AccountId', proyecto)] },
        Activo: { 'Fn::And': [{ Condition: 'Destino' }, eq('Estado', 'activo')] }
    };
    const Resources = {};
    function definir(id, Type, Properties, extra = {}) {
        Resources[id] = { Type, Condition: 'Destino', Properties, ...extra };
    }
    function rol(id, permisos) {
        definir(id, 'AWS::IAM::Role', {
            AssumeRolePolicyDocument: { Version: '2012-10-17', Statement: [{
                Effect: 'Allow', Principal: { Service: 'ecs-tasks.amazonaws.com' }, Action: 'sts:AssumeRole',
                Condition: { StringEquals: { 'aws:SourceAccount': proyecto },
                    ArnLike: { 'aws:SourceArn': base('ecs') + '*' } }
            }] },
            Policies: [{ PolicyName: id, PolicyDocument: { Version: '2012-10-17', Statement: permisos } }]
        });
    }
    definir('Registros', 'AWS::Logs::LogGroup', { RetentionInDays: 14 });
    rol('Ejecucion', [
        permiso('ecr:GetAuthorizationToken', '*'),
        permiso(['ecr:BatchCheckLayerAvailability', 'ecr:GetDownloadUrlForLayer', 'ecr:BatchGetImage'],
            base('ecr') + 'repository/programa-cajas'),
        permiso(['logs:CreateLogStream', 'logs:PutLogEvents'], arn('Registros')),
        permiso('secretsmanager:GetSecretValue', [ref('SecretoApp'), ref('SecretoRds')])
    ]);
    const objeto = id => 'arn:aws:s3:::' + bucket + '/' + id + '/caja-backup-' + id + '-*.dump';
    rol('Respaldo', [
        permiso('secretsmanager:GetSecretValue',
            ['SecretoCafeteria', 'SecretoTresAromas', 'SecretoAdicional'].map(ref)),
        permiso('s3:PutObject', [...negocios.map(objeto), sub(objeto('${NegocioAdicional}'))],
            { StringEquals: { 's3:x-amz-server-side-encryption': 'AES256' } })
    ]);

    // Separar la política de montaje del rol para evitar un ciclo con el sistema de archivos.
    const clientes = ['elasticfilesystem:ClientMount', 'elasticfilesystem:ClientWrite'];
    const denegar = Condition => ({
        Effect: 'Deny', Principal: '*', Action: clientes, Resource: '*', Condition
    });
    definir('EstadoPrivado', 'AWS::EFS::FileSystem', {
        Encrypted: true, BackupPolicy: { Status: 'DISABLED' },
        FileSystemPolicy: { Version: '2012-10-17', Statement: [
            denegar({ Bool: { 'aws:SecureTransport': 'false' } }),
            denegar({ ArnNotEquals: { 'aws:PrincipalArn': arn('Respaldo') } }),
            denegar({ Null: { 'elasticfilesystem:AccessPointArn': 'true' } })
        ] }
    }, { DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain' });
    definir('Acceso', 'AWS::EFS::AccessPoint', {
        FileSystemId: ref('EstadoPrivado'), PosixUser: { Uid: '1000', Gid: '1000' },
        RootDirectory: { Path: '/d08', CreationInfo: { OwnerUid: '1000', OwnerGid: '1000', Permissions: '700' } }
    });
    definir('Montaje', 'AWS::IAM::Policy', {
        Roles: [ref('Respaldo')], PolicyName: 'MontarEstadoD08',
        PolicyDocument: { Version: '2012-10-17', Statement: [
            permiso(clientes, arn('EstadoPrivado'), { StringEquals: {
                'elasticfilesystem:AccessPointArn': arn('Acceso')
            }, Bool: { 'aws:SecureTransport': 'true' } })
        ] }
    });
    definir('ClienteNfs', 'AWS::EC2::SecurityGroup', {
        GroupDescription: 'Cliente privado D08', VpcId: ref('Vpc'),
        SecurityGroupEgress: [{ IpProtocol: 'tcp', FromPort: 2049, ToPort: 2049,
            DestinationSecurityGroupId: ref('ServidorNfs') }]
    });
    definir('ServidorNfs', 'AWS::EC2::SecurityGroup', {
        GroupDescription: 'Montaje privado D08', VpcId: ref('Vpc'),
        SecurityGroupEgress: [{ IpProtocol: 'tcp', FromPort: 2049, ToPort: 2049, CidrIp: '127.0.0.1/32' }]
    });
    definir('EntradaNfs', 'AWS::EC2::SecurityGroupIngress', {
        GroupId: ref('ServidorNfs'), IpProtocol: 'tcp', FromPort: 2049, ToPort: 2049,
        SourceSecurityGroupId: ref('ClienteNfs')
    });
    for (const az of ['A', 'B']) definir('Destino' + az, 'AWS::EFS::MountTarget', {
        FileSystemId: ref('EstadoPrivado'), SecurityGroups: [ref('ServidorNfs')], SubnetId: ref('Subred' + az)
    });

    const entorno = {
        NODE_ENV: 'production', AWS_REGION: region, TENANT_SECRETS_PROVIDER: 'aws', PG_SSL: 'true',
        PG_POOL_MAX: '1', BACKUP_S3_BUCKET: bucket, BACKUP_DIR: '/app/backups', BACKUP_STATE_DIR: '/estado-d08'
    };
    const secreto = (Name, id, campo) => ({ Name, ValueFrom: { 'Fn::Join': ['', [ref(id), ':' + campo + '::']] } });
    definir('Vigilante', 'AWS::ECS::TaskDefinition', {
        NetworkMode: 'awsvpc', RequiresCompatibilities: ['FARGATE'], Cpu: '512', Memory: '1024',
        RuntimePlatform: { OperatingSystemFamily: 'LINUX', CpuArchitecture: 'X86_64' },
        TaskRoleArn: arn('Respaldo'), ExecutionRoleArn: arn('Ejecucion'),
        Volumes: [{ Name: 'estado', EFSVolumeConfiguration: {
            FilesystemId: ref('EstadoPrivado'), TransitEncryption: 'ENABLED',
            AuthorizationConfig: { AccessPointId: ref('Acceso'), IAM: 'ENABLED' }
        } }],
        ContainerDefinitions: [{
            Name: 'Respaldo', Essential: true, User: '1000:1000', Image: imagen, StopTimeout: 120,
            Command: ['node', 'scripts/backup-postgres.js', '--vigilar-actividad'],
            MountPoints: [{ SourceVolume: 'estado', ContainerPath: entorno.BACKUP_STATE_DIR, ReadOnly: false }],
            Environment: Object.entries(entorno).map(([Name, Value]) => ({ Name, Value })),
            Secrets: [secreto('CONTROL_DATABASE_URL', 'SecretoApp', 'CONTROL_DATABASE_URL'),
                ...['host', 'username', 'password'].map(k => secreto('RDS_MASTER_' + k.toUpperCase(), 'SecretoRds', k))],
            LogConfiguration: { LogDriver: 'awslogs', Options: {
                'awslogs-group': ref('Registros'), 'awslogs-region': region, 'awslogs-stream-prefix': 'd08'
            } }
        }]
    });
    const espacio = sub('ProgramaCajas/D08/${AWS::StackName}');
    function alarma(id, patron, ausencia) {
        definir('Filtro' + id, 'AWS::Logs::MetricFilter', {
            LogGroupName: ref('Registros'), FilterPattern: patron,
            MetricTransformations: [{ MetricNamespace: espacio, MetricName: id, MetricValue: '1' }]
        });
        definir('Alarma' + id, 'AWS::CloudWatch::Alarm', {
            AlarmActions: [ref('Avisos')], Namespace: espacio, MetricName: id, Statistic: 'Sum',
            Period: 60, Threshold: 1, EvaluationPeriods: ausencia ? 20 : 1,
            ComparisonOperator: ausencia ? 'LessThanThreshold' : 'GreaterThanOrEqualToThreshold',
            TreatMissingData: ausencia ? 'breaching' : 'notBreaching'
        }, { Condition: 'Activo' });
    }
    alarma('Fallo', '{ $.evento = "alerta_respaldo" }', false);
    const patron = id => '{ ($.tenant = "' + id + '") && (($.estado = "ok") || ($.estado = "sin_cambios")) }';
    for (const id of negocios) alarma('Ronda' + id, patron(id), true);
    alarma('RondaAdicional', sub(patron('${NegocioAdicional}')), true);
    definir('Servicio', 'AWS::ECS::Service', {
        Cluster: ref('Cluster'), LaunchType: 'FARGATE', PlatformVersion: '1.4.0', TaskDefinition: ref('Vigilante'),
        DesiredCount: { 'Fn::If': ['Activo', 1, 0] }, EnableExecuteCommand: false,
        DeploymentConfiguration: { MaximumPercent: 100, MinimumHealthyPercent: 0,
            DeploymentCircuitBreaker: { Enable: true, Rollback: true } },
        NetworkConfiguration: { AwsvpcConfiguration: {
            AssignPublicIp: 'ENABLED', Subnets: [ref('SubredA'), ref('SubredB')],
            SecurityGroups: [ref('GrupoAplicacion'), ref('ClienteNfs')]
        } }
    }, { DependsOn: ['Montaje', 'EntradaNfs', 'DestinoA', 'DestinoB', 'FiltroFallo',
        'FiltroRondaAdicional', ...negocios.map(id => 'FiltroRonda' + id)] });
    return { AWSTemplateFormatVersion: '2010-09-09', Parameters, Rules, Conditions, Resources };
}

module.exports = { plantilla };
if (require.main === module) {
    if (process.argv.length !== 3) throw new Error('Se requiere el proyecto de desarrollo.');
    process.stdout.write(JSON.stringify(plantilla(process.argv[2]), null, 2) + '\n');
}
