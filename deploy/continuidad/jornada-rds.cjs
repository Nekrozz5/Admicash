'use strict';

const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { evaluarJornada, medir } = require('../panel/recuperabilidad.cjs');

function limites(dia) {
    const { apertura, cierre } = evaluarJornada({ dia, muestras: [] });
    if (!apertura) throw new Error('Se requiere un día válido de La Paz.');
    return { inicio: Date.parse(apertura) - 300000, fin: Date.parse(cierre) };
}

function plantilla(proyecto, dia) {
    if (!/^\d{12}$/.test(proyecto)) throw new Error('Proyecto inválido.');
    const { inicio, fin } = limites(dia);
    const nombre = 'D08Jornada' + dia.replaceAll('-', '');
    const region = 'us-east-2';
    const grupo = '/aws/lambda/' + nombre;
    const recurso = (Type, Properties) => ({ Type, Condition: 'Destino', Properties });
    const arn = id => ({ 'Fn::GetAtt': [id, 'Arn'] });
    const politica = Statement => ({ Version: '2012-10-17', Statement });
    const permiso = (Action, Resource) => ({ Effect: 'Allow', Action, Resource });
    const rol = (Service, permisos, Condition) => recurso('AWS::IAM::Role', {
        AssumeRolePolicyDocument: politica([{
            Effect: 'Allow', Principal: { Service }, Action: 'sts:AssumeRole',
            ...(Condition && { Condition })
        }]),
        Policies: [{ PolicyName: 'Jornada', PolicyDocument: politica(permisos) }]
    });
    const logs = 'arn:aws:logs:' + region + ':' + proyecto + ':log-group:' + grupo + ':log-stream:*';
    const fn = 'arn:aws:lambda:' + region + ':' + proyecto + ':function:' + nombre;
    // El proveedor de Scheduler exige los tres dígitos de milisegundos.
    const fecha = t => new Date(t).toISOString();
    return {
        AWSTemplateFormatVersion: '2010-09-09',
        Conditions: { Destino: { 'Fn::And': [
            { 'Fn::Equals': [{ Ref: 'AWS::Region' }, region] },
            { 'Fn::Equals': [{ Ref: 'AWS::AccountId' }, proyecto] }
        ] } },
        Resources: {
            Registro: recurso('AWS::Logs::LogGroup', { LogGroupName: grupo, RetentionInDays: 14 }),
            Lector: rol('lambda.amazonaws.com', [
                permiso('rds:DescribeDBInstances', 'arn:aws:rds:' + region + ':' + proyecto + ':db:programa-cajas-dev-db'),
                permiso(['logs:CreateLogStream', 'logs:PutLogEvents'], logs)
            ]),
            Medidor: recurso('AWS::Lambda::Function', {
                FunctionName: nombre, Role: arn('Lector'), Runtime: 'python3.13', Handler: 'index.handler',
                MemorySize: 128, Timeout: 30,
                Environment: { Variables: { DIA: dia, GRUPO: { Ref: 'Registro' } } },
                Code: { ZipFile: readFileSync(join(__dirname, 'medir-rds.py'), 'utf8') }
            }),
            SinReintentos: recurso('AWS::Lambda::EventInvokeConfig', {
                FunctionName: { Ref: 'Medidor' }, Qualifier: '$LATEST',
                MaximumRetryAttempts: 0, MaximumEventAgeInSeconds: 120
            }),
            Grupo: recurso('AWS::Scheduler::ScheduleGroup', { Name: nombre }),
            Invocador: rol('scheduler.amazonaws.com', [permiso('lambda:InvokeFunction', fn)], {
                StringEquals: { 'aws:SourceAccount': proyecto },
                ArnEquals: { 'aws:SourceArn': arn('Grupo') }
            }),
            Agenda: {
                ...recurso('AWS::Scheduler::Schedule', {
                    Name: nombre, GroupName: { Ref: 'Grupo' },
                    ScheduleExpression: 'cron(0/5 * * * ? *)', ScheduleExpressionTimezone: 'UTC',
                    StartDate: fecha(inicio - 60000), EndDate: fecha(fin + 120000),
                    FlexibleTimeWindow: { Mode: 'OFF' },
                    Target: {
                        Arn: arn('Medidor'), RoleArn: arn('Invocador'),
                        Input: JSON.stringify({ turno: '<aws.scheduler.scheduled-time>' }),
                        RetryPolicy: { MaximumRetryAttempts: 0, MaximumEventAgeInSeconds: 120 }
                    }
                }),
                DependsOn: 'SinReintentos'
            }
        }
    };
}

// La ausencia de una posición invalida la serie incluso si los puntos vecinos se solapan.
function resumen(dia, filas) {
    const { inicio } = limites(dia);
    if (!Array.isArray(filas)) throw new Error('Se requiere una lista de eventos.');
    const reservas = new Map();
    for (const { flujo, registro: r } of filas) {
        const i = r?.indice;
        const t = inicio + i * 300000;
        if (!Number.isInteger(i) || i < 0 || i > 289 || r.dia !== dia || r.prueba !== false ||
            flujo !== 'posicion/' + String(i).padStart(3, '0') || r.turno !== new Date(t).toISOString() ||
            reservas.has(i)) throw new Error('Posición inválida o duplicada.');
        reservas.set(i, null);
        if (r.estado === 'sin_medida') continue;
        const ms = Date.parse(r.observado);
        if (r.estado !== 'valida' || !Number.isInteger(r.dias) || r.dias < 7 ||
            !(ms >= t && ms < t + 300000) || r.observado !== new Date(ms).toISOString() ||
            !Number.isFinite(Date.parse(r.punto)) || r.punto !== new Date(r.punto).toISOString()) {
            throw new Error('Muestra incompatible.');
        }
        const m = medir([{ id: 'programa-cajas-dev-db', estado: 'available', dias: r.dias, punto: r.punto }], ms);
        if (m.resultado === 'sin_medida') throw new Error('Punto inválido.');
        reservas.set(i, m);
    }
    const muestras = [...reservas.keys()].sort((a, b) => a - b).map(i => reservas.get(i)).filter(Boolean);
    const e = evaluarJornada({ dia, muestras });
    const errores = reservas.size - muestras.length;
    const omitidas = 290 - reservas.size;
    if ((errores || omitidas) && e.resultado === 'serie_en_objetivo') e.resultado = 'sin_cobertura';
    return { ...e, errores, omitidas, autoriza_operar: false };
}

module.exports = { plantilla, resumen };
if (require.main === module) {
    const [modo, dia, proyecto] = process.argv.slice(2);
    if (modo === 'plantilla' && process.argv.length === 5) {
        console.log(JSON.stringify(plantilla(proyecto, dia), null, 2));
    } else if (modo === 'resumen' && process.argv.length === 4) {
        const salida = resumen(dia, JSON.parse(readFileSync(0, 'utf8')));
        console.log(JSON.stringify(salida));
        if (salida.resultado !== 'serie_en_objetivo') process.exitCode = 1;
    } else throw new Error('Indica plantilla o resumen y la fecha.');
}
