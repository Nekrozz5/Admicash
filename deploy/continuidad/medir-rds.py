"""Lectura puntual de RDS. El flujo reserva el intervalo antes de consultar."""
import datetime as dt
import json
import os

import boto3
from botocore.config import Config


UTC = dt.timezone.utc
DB = "programa-cajas-dev-db"
CONFIG = Config(retries={"total_max_attempts": 1}, connect_timeout=3, read_timeout=5)


def ahora():
    return dt.datetime.now(UTC)


def iso(valor):
    return valor.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def handler(event, context):
    dia = os.environ["DIA"]
    grupo = os.environ["GRUPO"]
    if os.environ["AWS_REGION"] != "us-east-2" or not isinstance(event, dict):
        return {"resultado": "invalido"}
    inicio = dt.datetime.fromisoformat(dia + "T04:00:00+00:00") - dt.timedelta(minutes=5)
    try:
        turno = dt.datetime.fromisoformat(event["turno"])
        if turno.tzinfo is None or turno.utcoffset() != dt.timedelta(0):
            raise ValueError()
    except (KeyError, ValueError, TypeError):
        return {"resultado": "invalido"}
    indice, resto = divmod(turno - inicio, dt.timedelta(minutes=5))
    prueba = event.get("prueba") is True and indice < 0 and turno >= inicio - dt.timedelta(days=1)
    limite = turno + dt.timedelta(minutes=5)
    if resto or not (prueba or 0 <= indice <= 289) or not turno <= ahora() < limite:
        return {"resultado": "fuera_de_intervalo"}
    nombre = "prueba" if prueba else f"posicion/{indice:03d}"
    logs = boto3.client("logs", config=CONFIG)
    destino = {"logGroupName": grupo, "logStreamName": nombre}
    try:
        logs.create_log_stream(**destino)
    except logs.exceptions.ResourceAlreadyExistsException:
        return {"resultado": "ya_reservado"}
    registro = {"dia": dia, "indice": indice, "turno": iso(turno), "prueba": prueba}
    try:
        rds = boto3.client("rds", config=CONFIG)
        if ahora() >= limite:
            raise ValueError()
        respuesta = rds.describe_db_instances(DBInstanceIdentifier=DB)
        observado = ahora()
        base, = respuesta["DBInstances"]
        punto = base["LatestRestorableTime"]
        if (respuesta.get("Marker") or base["DBInstanceIdentifier"] != DB
                or base["DBInstanceStatus"] != "available" or base["BackupRetentionPeriod"] < 7
                or not turno <= observado < limite or punto > observado):
            raise ValueError()
        # Redondear de forma conservadora, nunca a favor del plazo.
        observado += dt.timedelta(microseconds=(-observado.microsecond) % 1000)
        if observado >= limite:
            raise ValueError()
        registro.update(estado="valida", observado=iso(observado), punto=iso(punto),
                        dias=base["BackupRetentionPeriod"])
    except Exception:
        # El fallo de lectura consume la reserva. No registrar respuestas ni excepciones.
        registro.update(estado="sin_medida")
    salida = logs.put_log_events(**destino, logEvents=[{
        "timestamp": int(ahora().timestamp() * 1000), "message": json.dumps(registro)
    }])
    if salida.get("rejectedLogEventsInfo"):
        return {"resultado": "sin_registro"}
    return registro
