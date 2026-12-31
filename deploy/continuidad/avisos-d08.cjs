'use strict';

// Canal técnico privado. La confirmación de la guardia se comprueba aparte.
function avisos(proyecto) {
    if (typeof proyecto !== 'string' || !/^\d{12}$/.test(proyecto)) throw new Error('Proyecto inválido.');
    const region = 'us-east-2';
    const nombre = 'ProgramaCajasD08Notificaciones';
    const tema = `arn:aws:sns:${region}:${proyecto}:${nombre}`;
    const ref = Ref => ({ Ref });
    const arn = id => ({ 'Fn::GetAtt': [id, 'Arn'] });
    const politica = (...Statement) => ({ Version: '2012-10-17', Statement });
    const recurso = (Type, Properties) => ({ Type, Condition: 'Destino', Properties });
    const cifrado = (Action, Resource) => ({
        Sid: 'ExigirTLS', Effect: 'Deny', Principal: '*', Action, Resource,
        Condition: { Bool: { 'aws:SecureTransport': 'false', 'aws:PrincipalIsAWSService': 'false' } }
    });
    const monitor = { Service: 'cloudwatch.amazonaws.com' };
    const condiciones = { StringEquals: { 'aws:SourceAccount': proyecto },
        ArnLike: { 'aws:SourceArn': `arn:aws:cloudwatch:${region}:${proyecto}:alarm:ProgramaCajasD08Vigilancia-*` } };
    return {
        AWSTemplateFormatVersion: '2010-09-09',
        Conditions: { Destino: { 'Fn::And': [
            { 'Fn::Equals': [ref('AWS::Region'), region] },
            { 'Fn::Equals': [ref('AWS::AccountId'), proyecto] }
        ] } },
        Resources: {
            Clave: recurso('AWS::KMS::Key', {
                EnableKeyRotation: true, MultiRegion: false, PendingWindowInDays: 30,
                KeyPolicy: politica({
                    Effect: 'Allow', Principal: { AWS: `arn:aws:iam::${proyecto}:root` },
                    Action: 'kms:*', Resource: '*'
                }, {
                    Effect: 'Allow', Principal: monitor, Action: ['kms:GenerateDataKey*', 'kms:Decrypt'], Resource: '*',
                    Condition: { StringEquals: { 'kms:EncryptionContext:aws:sns:topicArn': tema } }
                })
            }),
            Tema: recurso('AWS::SNS::Topic', { TopicName: nombre, KmsMasterKeyId: arn('Clave') }),
            Publicacion: recurso('AWS::SNS::TopicPolicy', {
                Topics: [ref('Tema')],
                PolicyDocument: politica(cifrado(['sns:Publish', 'sns:Subscribe'], ref('Tema')), {
                    Sid: 'AlarmasD08', Effect: 'Allow', Principal: monitor, Action: 'sns:Publish', Resource: ref('Tema'),
                    Condition: condiciones
                })
            }),
            Cola: recurso('AWS::SQS::Queue', {
                QueueName: nombre, SqsManagedSseEnabled: true, MessageRetentionPeriod: 1209600
            }),
            Entrega: recurso('AWS::SQS::QueuePolicy', {
                Queues: [ref('Cola')],
                PolicyDocument: politica(cifrado('sqs:*', arn('Cola')), {
                    Sid: 'EntregaD08', Effect: 'Allow', Principal: { Service: 'sns.amazonaws.com' }, Action: 'sqs:SendMessage',
                    Resource: arn('Cola'), Condition: { ArnEquals: { 'aws:SourceArn': ref('Tema') } }
                })
            }),
            Suscripcion: {
                ...recurso('AWS::SNS::Subscription', { TopicArn: ref('Tema'), Protocol: 'sqs', Endpoint: arn('Cola') }),
                DependsOn: ['Publicacion', 'Entrega']
            }
        },
        Outputs: { Avisos: { Condition: 'Destino', Value: ref('Tema') }, Cola: { Condition: 'Destino', Value: ref('Cola') } }
    };
}

module.exports = { avisos };
if (require.main === module) {
    if (process.argv.length !== 3) throw new Error('Se requiere el proyecto de desarrollo.');
    process.stdout.write(JSON.stringify(avisos(process.argv[2]), null, 2) + '\n');
}
