'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { plantilla, resumen } = require('../../deploy/continuidad/jornada-rds.cjs');
const dia = '2025-12-31';
const proyecto = '1'.repeat(12);
const { Resources: r } = plantilla(proyecto, dia);
const iso = ms => new Date(ms).toISOString();

test('D08 · clase de recurso, destino y permisos de una sola jornada', () => {
    assert.throws(() => plantilla(proyecto, '2025-02-29'));
    assert.throws(() => plantilla('*', dia));
    assert.ok(Object.values(r).every(a => a.Condition === 'Destino'));
    const a = r.Agenda.Properties;
    assert.equal(a.ScheduleExpression, 'cron(0/5 * * * ? *)');
    assert.equal(a.ScheduleExpressionTimezone, 'UTC');
    assert.equal(a.StartDate, '2025-12-31T03:54:00.000Z');
    assert.equal(a.EndDate, '2026-01-01T04:02:00.000Z');
    assert.equal(r.Medidor.Properties.Code.ZipFile.match(/[^\x00-\x7f]/g), null);
    assert.equal(a.Target.RetryPolicy.MaximumRetryAttempts, 0);
    assert.equal(r.SinReintentos.Properties.MaximumRetryAttempts, 0);
    assert.equal(JSON.parse(a.Target.Input).turno, '<aws.scheduler.scheduled-time>');
    const [db, logs] = r.Lector.Properties.Policies[0].PolicyDocument.Statement;
    assert.equal(db.Resource, 'arn:aws:rds:us-east-2:' + proyecto + ':db:programa-cajas-dev-db');
    assert.equal(db.Action, 'rds:DescribeDBInstances');
    assert.deepEqual(logs.Action, ['logs:CreateLogStream', 'logs:PutLogEvents']);
    assert.equal(r.Registro.Properties.RetentionInDays, 14);
    const cli = spawnSync('bash', ['deploy/aws-dev.sh', 'vigilancia', 'jornada', dia],
        { encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.equal(cli.status, 0);
    assert.deepEqual(JSON.parse(cli.stdout).Resources.Agenda, r.Agenda);
});

function jornada() {
    return Array.from({ length: 290 }, (_, indice) => {
        const t = Date.parse(dia + 'T03:55:00Z') + indice * 300000;
        return { flujo: 'posicion/' + String(indice).padStart(3, '0'),
            registro: { dia, indice, prueba: false, estado: 'valida', turno: iso(t),
                observado: iso(t + 30000), punto: iso(t - 60000), dias: 7 } };
    });
}

test('D08 · exige las 290 posiciones, acepta páginas desordenadas y conserva fallos', () => {
    const filas = jornada();
    const e = resumen(dia, filas.slice().reverse());
    assert.equal(e.resultado, 'serie_en_objetivo');
    assert.equal(e.autoriza_operar, false);
    assert.equal(e.mayorEdadHastaRelevoMs, 390000);
    for (const i of [0, 55, 289]) {
        const incompleta = resumen(dia, filas.filter((_, j) => i !== j));
        assert.equal(incompleta.resultado, 'sin_cobertura');
        assert.equal(incompleta.omitidas, 1);
    }
    assert.throws(() => resumen(dia, [...filas, filas[0]]));
    filas[30].registro.estado = 'sin_medida';
    assert.equal(resumen(dia, filas).errores, 1);
    assert.equal(resumen(dia, filas).resultado, 'sin_cobertura');
});

test('D08 · no confunde una lectura con el relevo dentro de 30 minutos', () => {
    const filas = jornada();
    for (const { registro: r } of filas) r.punto = iso(Date.parse(r.turno) - 26 * 60000);
    const e = resumen(dia, filas);
    assert.equal(e.fueraDeObjetivo, 0);
    assert.equal(e.mayorHuecoMs, 90000);
    assert.equal(e.resultado, 'sin_cobertura');
});

test('D08 · rechaza mensajes ajenos, instante inválido, prueba, retención corta y duplicados', () => {
    for (const cambio of [{ prueba: true }, { dias: 6 }, { indice: 290 }, { dia: 'otro' },
        { observado: dia + 'T04:00:00.000Z' }, { punto: dia + 'T03:56:00.000Z' }]) {
        const [fila] = jornada();
        Object.assign(fila.registro, cambio);
        assert.throws(() => resumen(dia, [fila]));
    }
    const [fila] = jornada();
    fila.flujo = 'posicion/001';
    assert.throws(() => resumen(dia, [fila]));
});

test('D08 · ejecuta el código incluido sin red, consume una sola reserva y omite datos privados', () => {
    const simulador = `
import sys, types
from unittest.mock import Mock
class Duplicado(Exception): pass
cliente = Mock()
cliente.exceptions.ResourceAlreadyExistsException = Duplicado
sdk = types.ModuleType("boto3")
sdk.client = lambda *a, **k: cliente
sys.modules["boto3"] = sdk
config = types.ModuleType("botocore.config")
config.Config = lambda **k: k
sys.modules["botocore.config"] = config
${r.Medidor.Properties.Code.ZipFile}
assert CONFIG['retries']['total_max_attempts'] == 1
os.environ.update(DIA='2025-12-31', GRUPO='aislado', AWS_REGION='us-east-2')
turno = dt.datetime(2025,12,31,3,55,tzinfo=UTC)
ahora = lambda: turno + dt.timedelta(seconds=5, microseconds=1)
cliente.describe_db_instances.return_value = {"DBInstances":[{
    "DBInstanceIdentifier":DB, "DBInstanceStatus":"available", "BackupRetentionPeriod":7,
    "LatestRestorableTime":turno, "Endpoint":"privado"}]}
cliente.put_log_events.return_value = {}
def evento(i):return {"turno":iso(turno+dt.timedelta(minutes=5*i))}
for i in [-1,1,290]:
    assert handler(evento(i),None)["resultado"]=="fuera_de_intervalo"
assert not cliente.describe_db_instances.called
m = handler(evento(0),None)
assert m["estado"]=="valida" and m["indice"]==0 and m["observado"].endswith("05.001Z")
assert "privado" not in str(cliente.put_log_events.call_args)
cliente.create_log_stream.side_effect = Duplicado
assert handler(evento(0),None)["resultado"]=="ya_reservado"
assert cliente.describe_db_instances.call_count==1
cliente.create_log_stream.side_effect = None
ahora = lambda: turno + dt.timedelta(minutes=5*289, seconds=10)
cliente.describe_db_instances.side_effect = RuntimeError("privado")
fallo=handler(evento(289),None)
assert fallo["estado"]=="sin_medida" and fallo["indice"]==289
assert "privado" not in str(cliente.put_log_events.call_args)
assert cliente.describe_db_instances.call_count==2
ahora = lambda: turno - dt.timedelta(minutes=10)
assert handler({**evento(-2),"prueba":True},None)["prueba"] is True
assert cliente.create_log_stream.call_args.kwargs["logStreamName"]=="prueba"
`;
    const x = spawnSync('python3', ['-I', '-B', '-S', '-c', simulador],
        { encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.equal(x.status, 0, x.stderr);
});
