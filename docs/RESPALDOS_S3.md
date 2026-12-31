# Respaldos PostgreSQL en S3

El respaldo lógico es una capacidad general del POS: cada negocio tiene su
propia base y su propio dump. En Ohio, r5 usa Cafetería y el piloto activo
verificado. Tres Aromas permanece suspendido y participa en mantenimiento.
Las parejas anteriores de Cafetería con `tresaromas` o `verificacion-rds`
solo corresponden a sus revisiones de ensayo.

El bucket de dev es `programa-cajas-dev-tenant-backups-195920580707` en `us-east-2`.
El stack `ProgramaCajasBackupDev` declara Block Public Access, propiedad del
bucket sin ACL, versionado, cifrado SSE-S3, bloqueo de SSE-C y acceso por TLS.
Tiene protección contra terminación y conserva el bucket y la política si se
elimina el stack. El comando `down` de ECS puede detener RDS sin eliminar respaldos.

## Retención

[La configuración existente](../deploy/s3-backup-lifecycle.json) se carga desde
CDK. Conserva la versión actual durante 90 días, las versiones anteriores
durante 30 días desde que pasaron a ese estado y las cargas multiparte
incompletas durante 7 días. Al expirar una versión actual, S3 crea un marcador
de borrado. Una segunda regla quita el marcador cuando ya no quedan versiones
de datos para esa clave. Las reglas también se aplican a objetos existentes.

## Infraestructura y permisos

Ejecuta desde WSL con la sesión de AWS del proyecto y Docker disponibles.

```bash
export AWS_PROFILE=jairo-admin AWS_REGION=us-east-2
docker info --format '{{.ServerVersion}}'
aws sts get-caller-identity --region us-east-2
bash deploy/aws-dev.sh backup-storage status
```

En el bucket preexistente, comprueba la configuración actual y las fechas de
las versiones antes de adoptar. La plantilla de importación refleja versionado,
SSE-S3 con SSE-C bloqueado, propiedad, bloqueo público y la política
`RequireTLS`. Si el bucket tiene otras declaraciones de política
o lifecycle, incorpóralas a IaC antes de aprobar la actualización. El primer
`status` puede devolver `NoSuchLifecycleConfiguration`.

Con autorización para el cambio compartido, adopta el bucket y su política
una vez. En las preguntas de CDK ingresa `programa-cajas-dev-tenant-backups-195920580707`.
Revisa que el diff mantenga el identificador del bucket y agregue las reglas
esperadas antes de desplegar. Para un bucket nuevo, usa directamente `deploy`.

```bash
bash deploy/aws-dev.sh backup-storage adopt
bash deploy/aws-dev.sh backup-storage diff
bash deploy/aws-dev.sh backup-storage deploy
bash deploy/aws-dev.sh backup-storage status
```

Las tareas puntuales usan imágenes de ECR, las subredes y el security group
de la aplicación para acceder al RDS privado. El servicio web no requiere
permisos sobre S3. La tarea de respaldo tiene `s3:PutObject` solo para las
claves de dumps y exige SSE-S3. La tarea de restauración necesita
`s3:GetObjectVersion` para el prefijo exacto del negocio elegido. Una identidad
operadora necesita `s3:ListBucketVersions` para elegir una versión manualmente
y los permisos de ECS para lanzar y supervisar las tareas.

La tarea de restauración lee el registro con `CONTROL_DATABASE_URL` y necesita
acceso a la conexión de aplicación del otro negocio para comprobar que responde.
Resuelve el secreto desde la referencia del registro. Su nombre puede diferir
del slug. Verifica cada dirección por separado.

**AWS dev, 23 de diciembre de 2026.** La revisión 18 de recuperación usa
[una imagen dedicada](AWS-DEV.md#imagen-y-permisos-del-ensayo-de-recuperación)
que admite v9, v10, v29 y v30. Con la pareja de esa revisión, las únicas referencias
de sonda permitidas bajo el prefijo de negocios son `cafeteria-local-20261216`
y `tresaromas`, con la versión vigente. Los prefijos de objetos siguen los
slugs `cafeteria` y `tresaromas`. La política excluye el secreto del propietario.
Verifica que las referencias sigan coincidiendo con el registro antes de
repetir la prueba. Si cambian, actualiza el mapeo en CDK y valida su política
con `aws:RequestedRegion=us-east-2` antes del despliegue autorizado.

Se canceló la eliminación de `restore-admin` después de verificar el rol
dedicado de PostgreSQL. Mantén disponible el secreto mientras esta tarea lo
necesite. El servicio web sigue con su propia imagen y sus permisos.

Para crear y eliminar la base temporal, el ejecutor requiere una URL de
mantenimiento dirigida a `postgres` en el RDS de dev, en el campo
`connectionString` del secreto `programa-cajas/dev/restore-admin`. Si hace falta
aprovisionarlo, usa una sesión administrativa autorizada dentro de la VPC.
Crea el rol dedicado y asigna su contraseña mediante `\password` de psql.

```sql
CREATE ROLE programa_cajas_restore WITH LOGIN CREATEDB NOINHERIT NOSUPERUSER NOCREATEROLE NOREPLICATION;
GRANT CONNECT ON DATABASE postgres TO programa_cajas_restore;
\password programa_cajas_restore
```

Guarda en Secrets Manager únicamente la URL de ese rol, con la contraseña
codificada para URL y sin desactivar la verificación TLS. El contenedor usa
el certificado de RDS de la imagen. El rol necesita permiso para crear bases
y administrar sus propias bases temporales. No le concedas permisos sobre
tablas de los tenants ni sobre la base de control.

## Ejecutar y comprobar los respaldos

Despliega una etiqueta de imagen nueva desde el checkout autorizado. El
siguiente comando usa la versión de `package.json`.

```bash
bash deploy/aws-dev.sh up --version "$(node -p 'require("./package.json").version')"
bash deploy/aws-dev.sh backup --all
```

La opción `--all` incluye los negocios activos, suspendidos y los que tienen
`schema_version > 0`. Solo se excluye de ese conjunto un negocio archivado
cuya base ya no figura en `pg_catalog.pg_database` del clúster de control.
Esta comprobación presupone que las bases operativas comparten ese clúster.
El registro histórico se conserva. Una base archivada con versión registrada
que aún existe sigue requiriendo respaldo.

Si falta una base activa o suspendida, o falla la conexión a una base incluida,
el script registra el error por slug y continúa con las demás. Comprueba que
cada negocio incluido tenga un resultado `ok`. ECS devuelve un código distinto
de cero si hay algún fallo o si el inventario está vacío.

Cada ejecución comparte un identificador UTC con UUID. La candidata de
mantenimiento usa `<slug>/caja-backup-<slug>-s1-<ejecución>.dump` en S3.
El restaurador también admite el nombre anterior sin `s1-`. Se usa `pg_dump` en
formato custom. El script exige confirmación de SHA-256 y `VersionId` de S3
antes de actualizar `ultimo_backup_exitoso` y emitir el resultado `ok`.
Una subida individual admite dumps de hasta 5 GiB.

El formato `s1` registra en los metadatos del objeto la versión efectiva del
historial, la hora UTC del corte, el número de tablas y una huella SHA-256
del contenido. La tarea exporta una instantánea de PostgreSQL y mantiene
abierta la transacción de lectura mientras `pg_dump --snapshot` toma la copia.
Así, una escritura confirmada tras el corte queda fuera de ambas lecturas.
Por cada tabla ordinaria se ordenan las huellas de las filas y se consumen
en lotes de 512. Esto limita la memoria del cliente. Hay que medir CPU,
lecturas, espacio temporal para ordenar y duración de la transacción en
bases grandes. Evita migraciones de esquema simultáneas al corte.

Exige `coincide=true` en el evento final para dar por conciliada una copia
con inventario. La verificación abarca filas de tablas ordinarias, incluidos
pagos, ventas, existencias, saldos y registros históricos. Las secuencias,
funciones, permisos y objetos grandes requieren comprobaciones específicas.
Los archivos históricos sin metadatos mantienen los controles de integridad y
esquema anteriores. Conserva evidencia separada del contenido del origen para
aceptar esos archivos. Los dumps locales sin S3 mantienen su nombre y rotación.

`bash deploy/aws-dev.sh backup cafeteria` respalda un tenant.
`npm run backup -- cafeteria` mantiene el respaldo local si no se configura
`BACKUP_S3_BUCKET`. Con S3 configurado, `BACKUP_KEEP_LOCAL=true` conserva una
copia y `MAX_BACKUPS_LOCAL` limita la cantidad por tenant en `BACKUP_DIR`.
El almacenamiento de la tarea ECS es efímero.

Para cotejar los objetos, repite la consulta por cada slug con resultado
`ok` y compara las claves y versiones con el log de la ejecución.

```bash
bucket=programa-cajas-dev-tenant-backups-195920580707
read -r -p 'Slug del negocio respaldado: ' tenant
aws s3api list-object-versions --bucket "$bucket" --prefix "$tenant/" \
  --query 'Versions[].[Key,VersionId,LastModified,Size]' --output table
```

## Ensayo aislado de restauración

Selecciona `key` y `versionId` de la misma línea exitosa. Confirma el
esquema **del archivo al momento del corte** con el inventario de origen.
El restaurador local admite exclusivamente `v9`, `v10`, `v29` y `v30`. La versión actual
del negocio puede haber cambiado desde el respaldo. La versión del objeto
identifica los bytes guardados y debe tener SHA-256 en S3.

**Corte de una migración.** `bash deploy/aws-dev.sh migrate --all` ejecuta
`backup --all` **antes** de migrar. Esas copias sirven para volver al estado
anterior. El campo `schema_version` del registro central cambia después y
no clasifica los objetos históricos. Guarda por negocio el historial del
corte, la hora UTC, la clave, el VersionId y el SHA-256. Tras comprobar el
nuevo esquema, genera con autorización una segunda copia para ensayar la
recuperación de esa versión. Conserva las dos. Si falta evidencia del
historial del archivo, evita adivinar la versión o saltar validaciones.

Los dos negocios deben estar activos, en bases distintas, con usuarios
propios y una estación activa por negocio. `--probe` identifica el negocio
que debe seguir disponible. Tras la baja de Tres Aromas, la nueva pareja de
ensayo es Cafetería y el piloto verificado. No reactivar el suspendido ni
modificar una copia para que el ensayo pase. El modo piloto de r5 exige
`RESTORE_PAIR=piloto`, `RESTORE_PILOT_SLUG`, v30 y sonda explícita. Acepta
solo el par configurado en la tarea. Al recuperar Cafetería usar la sonda
del piloto y en el otro sentido usar `cafeteria`. Antes de descargar, se
comprueban registro, vínculos con las bases, aislamiento y estación activa.
La configuración anterior se mantiene para reproducir ensayos históricos.
El envoltorio usa Node y las dependencias del proyecto para validar los
argumentos antes de llamar a AWS. Si faltan [permisos](#infraestructura-y-permisos),
detente sin ampliarlos desde el ensayo.

**Solo en destino autorizado.** Acuerda los [criterios de recuperación](#aceptación-por-negocio)
y pide autorización específica para crear y eliminar la base temporal en
el RDS compartido. La confirmación `--apply` es obligatoria.

```bash
export RESTORE_PAIR=piloto RESTORE_PILOT_SLUG="${piloto:?Falta el alias verificado}"
read -r -p 'Clave del dump: ' clave
read -r -p 'VersionId de la misma línea: ' version_id
esquema=v30
read -r -p 'Slug del otro negocio que debe seguir disponible: ' sonda
bash deploy/aws-dev.sh backup-restore "$clave" "$version_id" "$esquema" --probe "$sonda" --apply
```

El ejecutor descarga esa versión exacta, compara su SHA-256 y genera el nombre
`restore_<negocio>_<uuid>`. Contrasta ese nombre con todas las bases registradas
y crea la base desde `template0` con conexiones inicialmente deshabilitadas.
Revoca acceso a `PUBLIC` antes de habilitar conexiones. Ejecuta `pg_restore`
en una sola transacción sin recrear la base de origen ni aplicar ACL o dueños
del dump. La comprobación posterior se ejecuta en una transacción de solo
lectura. Verifica nombre, OID e historial exacto, descarta usuarios ajenos y
cuenta una muestra de hasta diez usuarios propios. Requiere una estación
física. Una base en incorporación sin estación queda fuera del ensayo.

- **v9** comprueba el retiro del stock directo y los lotes y la restricción de tipos.
- **v10** comprueba auditoría, proveedores, ámbito fiscal y los índices propios de esa versión.
- **v29** exige las migraciones de 1 a 29 y rechaza la columna, la restricción
  o el índice de códigos de barras de v30.
- **v30** exige las migraciones de 1 a 30, la columna de barras, la
  restricción de formato y el índice único parcial que incluye las bajas.
- **v29 y v30** verifican la estructura de costos de servicios, PL/pgSQL,
  la función de UUID, la separación del registro central y una estación activa.
  Se contrasta el negocio en las tablas con `tenant_id`, los vínculos de turnos
  y movimientos y el último saldo físico del Kardex por insumo y sede cuando
  hay historial. Si hay pagos, su suma debe coincidir con el importe de cada
  movimiento. Compara `movimientos_sin_desglose` con el inventario del corte.
  Conserva los históricos sin desglose y detén la aceptación si aparece
  una omisión nueva. Se identifican las ampliaciones de invitaciones, sedes y operación.
  Coteja las ampliaciones detectadas con el inventario del corte. Un historial
  1–30 por sí solo no dice cuáles estaban instaladas.

No se migra la copia ni se cambia el registro de conexiones. Los conteos y
controles internos deben complementarse con la comparación independiente
del corte. Conserva el inventario en un canal privado, sin volcar datos al log.

La prueba del segundo tenant verifica su base, el acceso a una caja activa y
la presencia de usuarios de ese tenant antes, durante y después de
`pg_restore`. Al menos una lectura debe completarse mientras PostgreSQL
reporta la misma transacción de restauración abierta. Guarda el ID de la
tarea, las líneas JSON con horario UTC, el resumen y el código de salida.
El ensayo borra únicamente la base temporal que creó, tras verificar el nombre
y el OID, y registra una última lectura del otro negocio.

Si la tarea se interrumpe y queda una base temporal, utiliza el nombre del
evento `creacion_temporal_inicio`. Comprueba su propietario, OID y ausencia
en el registro central antes de pedir autorización para borrarla manualmente.
Conserva el respaldo en S3 como evidencia.

[Antecedentes de la validación en AWS](EVIDENCIA_RDS_ECS_DEV.md#validación-de-respaldos-por-tenant-en-s3-del-30-de-noviembre-de-2026)

### Evidencia de laboratorio

El 22 de diciembre de 2026, con PostgreSQL 18.7 por socket privado, la
[integración](../tests/integration/postgres-restore.test.js) preparó dos
negocios sintéticos desde v11, los actualizó hasta v30 y comprobó en ambos
sentidos `pg_dump` custom y `pg_restore` reales. Coincidieron el historial,
las extensiones, los usuarios, los dispositivos, las estaciones, los turnos, los productos,
los documentos fiscales, las ventas, los pagos y las existencias. Se midió
la lectura simultánea del otro negocio y se verificó la retirada de las
temporales. Se rechazó un descuadre de un centavo y se simuló el fallo de
la sonda en cada fase, incluida la última lectura después de la retirada.

En ensayos adicionales de 21.03 se recuperaron archivos sintéticos completos
v9 y v10 y copias v30 con las variantes de sedes y operación. Otro ensayo
v30 cotejó 100.001 ventas mientras el segundo negocio seguía disponible.
El informe local de 21.03 conserva los comandos y las mediciones. Las
[pruebas unitarias](../tests/unit/restore-postgres.test.js) de v9 y v10
usan respuestas simuladas y se ejecutan sin PostgreSQL.

Se repitieron los ensayos con PostgreSQL 16.13 local y los clientes 16.16
de la imagen de ECS, montando en lectura las fuentes actualizadas. Se
recuperaron copias sintéticas de la pareja actual en v29 y v30 y del par
histórico en v30. La subida y la descarga de laboratorio usaron un doble.
Al añadir una versión de esquema, mantener los validadores históricos y
añadir la nueva versión al selector, al envoltorio y a las regresiones.
La prueba unitaria exige que se reconozca la versión operativa vigente.

### Evidencia de AWS dev

El 23 de diciembre de 2026, la revisión 18 leyó la versión seleccionada del
respaldo de `cafeteria` del día 22 y comprobó su SHA-256. La carga con
`pg_restore` duró 0,911 segundos. El otro negocio, `tresaromas`, respondió en
las cuatro fases, con cuatro lecturas solapadas. **El primer ensayo salió con
código 1** en el control de identidad, historial o estructura de v29. El
ejecutor confirmó la eliminación de su temporal y se detuvo la secuencia.
Una carga completada no acredita por sí sola la recuperación del negocio.

El respaldo empezó a las 00:11:19 UTC del día 22. Los registros de migración
confirmaron v29 a las 00:12:45 y 00:12:46 UTC. En ambas bases se encontraron
migraciones posteriores al inicio de ese respaldo. Se conservaron los archivos
anteriores y se generaron dos copias nuevas el día 23 con el historial 1–29
ya comprobado. El mismo validador aceptó ambas sin cambiar sus condiciones.

| Base recuperada | Inicio del respaldo UTC del 23/12 | Bytes | Otra base disponible | Lecturas solapadas | Duración de pg_restore | Desde creación de tarea hasta validación final |
| --- | --- | ---: | --- | ---: | ---: | ---: |
| cafeteria | 13:43:45.662 | 268085 | tresaromas | 4 | 1,015 s | 28,559 s |
| tresaromas | 13:44:58.184 | 256017 | cafeteria | 4 | 1,025 s | 27,871 s |

Las dos tareas finalizaron con código 0 y `restauracion_verificada`. Se
verificaron VersionId, SHA-256, 29 migraciones, aislamiento, controles de
negocio, las cuatro fases de lectura del otro negocio y retirada de cada
temporal por nombre y OID. Los tiempos incluyen el arranque de ECS en la
última columna. No se cambió la conexión del POS ni se probó una reapertura.
Se requiere una conciliación independiente al corte para aceptar la pérdida
de datos y el tiempo de recuperación del servicio. El control central se
evalúa por separado.

### Aceptación por negocio

Para cada negocio del piloto se admiten hasta **30 minutos** de antigüedad
del punto recuperable (RPO) y **15 minutos** para volver a operar (RTO).
El RPO rige mientras las cajas estén operativas, incluso con el panel apagado.
Contar el RTO desde el incidente hasta el primer cobro nuevo conciliado de
ambas cajas, con el aprovisionamiento, la conmutación y el reingreso.
Los objetivos del control central se evalúan por separado.

El último punto sano y verificado tiene prioridad. Mantener la retención de
siete días en RDS y la [política de S3](#retención) de 90 días para versiones
actuales. Verificar la existencia de una copia de cierre por jornada. Usar la
infraestructura disponible con un objetivo de cero costo fijo adicional. Los
plazos y la retención no prueban el costo ni crean una programación diaria.
Revisar consumo y facturación antes de activar tareas periódicas nuevas.

El ensayo sintético en Chromium mide desde el incidente simulado hasta comprobar
el cobro y el inventario con el servidor de aplicación ya arrancado. El
intervalo entre el corte y el incidente se calcula con el reloj de la base.
El recorrido local con conciliación obtuvo 2,645 s y 0,149 s respectivamente.
La copia quedó bloqueada hasta incorporar el cambio de precio posterior al
corte. Estos tiempos corresponden al escenario sintético.

Para el destino, mide también el aprovisionamiento, la conmutación y la
reapertura. Contrasta la última transacción incluida con la última confirmada
y concilia cualquier diferencia. Los dumps manuales no garantizan un RPO de
30 minutos durante todo el día. Revisa periódicamente la antigüedad del
último punto recuperable y prueba la recuperación a un instante concreto,
incluida la separación de negocios. Detén la aceptación si falta evidencia o
si se supera cualquiera de los dos límites.

1. Administración de bases y el titular confirman negocio, responsable,
   revisión, ventana, permisos, costo, reversión y retención. Fijan el tiempo
   máximo para recuperar el servicio (RTO) y la pérdida máxima admisible (RPO).
2. Conserva una copia cifrada por base. Registra corte UTC, versión de esquema,
   ampliaciones, versiones de servidor y clientes, clave, VersionId, tamaño y
   SHA-256. Contrasta acceso, TLS, cifrado y retención efectiva con lo acordado.
3. Ensaya cada dirección por separado en una base nueva sin tráfico. Exige
   salida cero, evento final `restauracion_verificada`, las cuatro fases de
   lectura del otro negocio y al menos una lectura solapada. Coteja la
   evidencia con los totales, pagos, saldos y marcadores de cada origen.
   Si necesitas consultar datos adicionales, prepara una recuperación
   aislada supervisada con autorización propia. La CLI retira su temporal.
4. Mide hasta la validación funcional, identifica la última operación
   recuperable y concilia el intervalo perdido y las operaciones posteriores.
   Registra tiempos y pérdida frente a RTO y RPO. Ante una diferencia o un
   fallo, detén el cambio de conexión, conserva origen y respaldo y aísla
   cualquier copia residual. Para revertir usa una aplicación compatible con
   el historial y concilia los cobros antes de reabrir. No sustituyas bases.

#### Copias periódicas según la actividad del negocio

La vigilancia abarca **00:00 a 00:00 del día siguiente en La Paz**. El
horario de cada negocio lo determinan sus movimientos y turnos. Se puede
analizar una sola ronda con `--actividad` o mantener un proceso de
[revisión por actividad](../scripts/lib/vigilar-actividad.js) con
`--vigilar-actividad` en el [ejecutor de mantenimiento](../scripts/backup-postgres.js).
Ambas opciones requieren un destino de respaldo. El proceso continuo puede
crear objetos y generar gasto. Requiere autorización antes de activarlo.
Estas opciones no instalan tareas, realizan migraciones ni cambian el panel.

1. Al iniciar y cada 15 minutos, revisar el registro de negocios y contrastar
   cada base con el último respaldo confirmado. Se incluye el negocio sin
   cajas abiertas. La revisión periódica corre aunque no lleguen avisos.
2. Tras confirmar una apertura, cierre o reapertura, PostgreSQL avisa al
   proceso continuo del negocio correspondiente. Se solicita una revisión
   inmediata, incluida la del último cierre. Un cambio durante una copia se
   revisa al terminarla. Los avisos de una misma base se agrupan.
3. Ventas, ajustes de inventario, cambios de precios, permisos o revocaciones
   se respaldan en la siguiente revisión tras su confirmación. El reloj
   periódico no se reinicia con cada venta. Una caja abierta sin cambios
   puede omitir la copia igual que una cerrada.
4. Ante un resultado idéntico, se informa `sin_cambios` y se omite la subida.
   En las rondas individuales se contabiliza en `omitidos`. El corte y
   `ultimo_backup_exitoso` conservan su fecha. La omisión no acredita un
   punto nuevo ante el supervisor. En r5 una suspensión en v30 fuerza una
   copia al cambiar el estado. En las rondas posteriores se compara todo
   el inventario de la base suspendida sin exigir una señal de turno ni
   mantener una conexión de escucha. Se copia si hay cambios, al reactivar,
   al faltar evidencia o al alcanzar el plazo de renovación. Se mantienen
   los envíos pendientes de conciliación. Las versiones incompatibles y los
   archivados incluidos en mantenimiento conservan la copia completa, al
   igual que las órdenes manuales, `--all` y las copias de migración.

**Avisos de turno en v30.** El [ejecutor separado](../scripts/senal-turnos.js)
instala únicamente el aviso de apertura, cierre y reapertura. La función
se ejecuta con los permisos de quien opera y envía un aviso vacío al
confirmar la transacción. El vigilante r5 sigue cotejando el inventario
completo al no disponer del indicador de escrituras. Medir la carga real
antes de activarlo. Un aviso no confirma una copia.

Usar un ejecutor de mantenimiento revisado que incluya este archivo, fuera
del panel y del POS. La imagen publicada r5 no incluye el instalador.
Se requieren Ohio, TLS, conexión de control, el proveedor AWS de secretos
y el alias privado contrastado con el registro. Revisar primero sin cambios
en cada uno de los dos negocios activos.

```bash
export RESTORE_PILOT_SLUG="${piloto:?Falta el alias verificado}"
node scripts/senal-turnos.js cafeteria
node scripts/senal-turnos.js "$piloto"
```

Si informa `ausente`, reservar una ventana sin tráfico y comprobar un
respaldo recuperable reciente. Con autorización de esquema por negocio,
usar el rol de migración separado. El inicio UTC corresponde al momento
anterior a pedir la copia, en formato ISO con milisegundos y Z. La marca
del control debe ser posterior o igual al inicio y este debe estar dentro
de los últimos 30 minutos. Esta comprobación no valida el archivo en S3.

```bash
node scripts/senal-turnos.js "$negocio" --apply "$inicio_utc"
node scripts/senal-turnos.js "$negocio"
```

El ejecutor verifica la identidad de la base, el historial y la estación.
Si hay conflictos con la señal, cambios del registro o escrituras que
impidan el bloqueo, detenerse y revisar. No sobrescribe una instalación
distinta. Comprobar `instalada` y después verificar el cierre, el respaldo y
su restauración con la señal. Repetir por separado para el segundo negocio.
En caso de interrupción, consultar antes de reintentar. Ante un fallo
posterior, mantener los respaldos completos y revisar con el responsable
de esquema la desactivación de `d08_turno` sobre la tabla de origen
verificada (`public.cajas` u `operacion.cajas`). Conservar las copias y el
historial. Una señal desactivada requiere revisión manual.

**Detección de cambios en v30.** La [extensión del laboratorio](../scripts/lib/senal-respaldo.js)
solo se instala en bases sintéticas registradas por el ensayo. El instalador
comprueba identidad e historial de cada base. Los disparadores de las
tablas operativas actualizan en la misma transacción un indicador persistente
con hasta 64 filas por negocio. Al revertirse la operación se revierte también
el indicador. El aviso de turno no incluye datos del cliente. Si se pierde
un aviso, la próxima revisión o el reinicio contrasta el estado real.

Cuando coinciden el indicador, la cobertura de los disparadores, la estructura,
las secuencias y la referencia de control, se evita ordenar y recorrer las
filas comerciales. Sin indicador completo se coteja el inventario. Si cambia
el indicador, se compara el contenido en la instantánea de la copia. Una
actualización sin efecto puede renovar el indicador local sin subir otro
archivo. El inventario restaurado incluye también la tabla del indicador.
Las secuencias se leen por separado de la garantía transaccional de las filas.
Evitar migraciones concurrentes. El rol de mantenimiento debe poder leer
la señal. No se otorgan al POS permisos para respaldar.

**Fallo y conciliación.** Un error previo al envío produce una alerta local
y un reintento al minuto. Una confirmación incierta requiere conciliación.
El proceso continuo mantiene en `BACKUP_STATE_DIR` un registro privado
`.envio-*.json` desde antes de enviar hasta confirmar la versión, el SHA-256,
el registro de control y la marca local. Si persiste, se bloquea el envío
automático de ese negocio, también al reiniciar. El vecino sigue protegido.
Conciliar ejecución, hora, suma de comprobación, versiones y estado de
control antes de retirar el bloqueo con autorización. Preservar la evidencia.
Verificar por separado que las alertas lleguen a la guardia.

**Conciliar un envío con versión conocida.** El [ejecutor de conciliación](../scripts/conciliar-envio.js)
es una herramienta separada de mantenimiento para la pareja registrada en
v30. Se probó montando el archivo de solo lectura sobre la imagen local r4.
Las imágenes r4 y r5 por sí solas no lo contienen. El panel y el POS no lo
ejecutan. La conciliación mediante restauración solo admite la pareja activa
configurada. Ante un envío incierto del negocio suspendido, conservar la
intención y la versión y escalar al responsable de recuperación sin reactivarlo.

1. Identificar en el registro privado la ejecución pendiente. El responsable
   debe revisar todas las versiones de esa clave exacta y el historial de
   confirmaciones del control. Si falta la versión, hay varias sin aclarar,
   la identidad cambió o queda pendiente la ruta antigua, mantener el bloqueo.
   Conservar la evidencia. No elegir la última versión por su fecha.
2. Con autorización de la intervención, comprobar el destino y detener el
   vigilante con SIGTERM. Esperar las copias y evitar otras rondas o
   migraciones. El ejecutor exige el mismo bloqueo de PostgreSQL que usa el
   vigilante. Preparar la supervisión de los demás negocios durante la pausa.
3. Solo con permiso de lectura de la versión, de creación y retirada de la
   base temporal y de archivo de la intención, ejecutar en mantenimiento
   con el directorio privado montado y el entorno del restaurador. Definir
   explícitamente `CONTROL_DATABASE_URL` y `RESTORE_DATABASE_URL`. Si falta
   cualquiera de las dos, se cancela la conciliación antes de conectar.

   ```bash
   node scripts/conciliar-envio.js "$negocio" "$ejecucion" "$version_id" --probe "$vecino" --apply
   ```

   Prever dos lecturas de la versión exacta, capacidad de PostgreSQL,
   espacio temporal y posibles costes. La primera contrasta los bytes,
   el SHA-256 previo al envío, el cifrado, el esquema y la hora de corte.
   La segunda realiza la restauración aislada y comprueba el inventario
   y la continuidad del vecino. La herramienta comprueba de nuevo la
   asociación del negocio y el contenido de la intención antes de moverla.
4. Verificar el resultado y los dos archivos del expediente privado
   `.conciliacion-*`. Solo `verificacion.json` junto a `intencion.json`
   acredita que se archivó el pendiente. Si hubo una interrupción, revisar
   ambas rutas y la retirada de la temporal antes de repetir. No borrar
   expedientes parciales. El procedimiento no actualiza el último respaldo
   exitoso ni renueva el RPO. Reanudar el vigilante con autorización y
   comprobar la primera ronda. Los cambios posteriores al corte siguen
   requiriendo copia. El procedimiento no autoriza abrir el panel.

**Antes de activar en destino.** Preparar y autorizar la instalación por
base y comprobar la restauración. Para `--actividad` y `--vigilar-actividad`,
montar `BACKUP_STATE_DIR` en una ruta absoluta ausente de la imagen, con modo 700 y
propiedad del usuario de mantenimiento. El ejecutor rechaza una ruta ausente,
enlazada o anidada en el directorio de trabajo. Verificar el montaje después
de reemplazar la tarea. La validación de la ruta no demuestra persistencia.

Reservar `BACKUP_DIR` para el trabajo privado de cada contenedor. Allí pueden
quedar archivos temporales de PostgreSQL y volcados ante una parada abrupta.
No compartir ese espacio entre tareas. Conservar y conciliar primero cualquier
`.envio-*.json` de la ruta antigua. El ejecutor comprueba ambas ubicaciones
si son visibles durante la transición. No retirar el volumen anterior con
envíos pendientes. Mover solo el estado verificado con autorización.
Las marcas `.actividad-*.json` tienen
modo 600. Su pérdida fuerza una copia. Un directorio efímero perdería
también la evidencia de envíos pendientes. El vigilante mantiene una conexión
de control para excluir un segundo proceso y una conexión de escucha por
negocio, además de las conexiones necesarias para respaldar. Se limitan a dos
las comprobaciones de copia simultáneas. Medir capacidad, duración, costo y
margen real para los objetivos de recuperación antes de ampliar el piloto.
Conservar el control de conexión y gasto al margen del panel.

Para detener el proceso de mantenimiento usar SIGTERM y esperar las copias
en curso. Volver al mecanismo anterior de respaldos completos autorizados
si hay dudas sobre la vigilancia. Conservar las referencias y evitar
ejecuciones superpuestas.

La marca ahorra subidas, pero no comprueba la existencia actual de la versión
en S3. Con la política prevista de 90 días se fuerza una renovación a los 89
días de antigüedad. Antes de activar el modo, verificar la retención efectiva,
la presencia del objeto y la restauración independiente. Si hay dudas sobre
la copia, exigir una copia completa y comprobarla. Un día sin aperturas ni
cambios no crea un cierre ficticio. Conservar la fecha del último cierre
real para la conciliación y mantener el requisito del día anterior en la
selección de emergencia.

#### Revisar una jornada de mediciones

Para la jornada del piloto, `node deploy/panel/recuperabilidad.cjs --jornada`
recibe por entrada estándar un JSON con `dia` en formato `AAAA-MM-DD` de
La Paz y el arreglo `muestras`. El día 2026-12-30 va de 2026-12-30T04:00:00Z
a 2026-12-31T04:00:00Z. Conservar las lecturas de ambos extremos aunque no
haya ventas o el panel esté apagado. Esta evaluación de RDS se mantiene
separada de las omisiones de copias por negocio.

Para analizar solo un tramo de lecturas ya guardadas se conserva `--serie`.
El intervalo del siguiente ejemplo sintético dura 20 minutos.

```bash
node deploy/panel/recuperabilidad.cjs --serie <<'JSON'
{"apertura":"2025-01-01T12:00:00Z","cierre":"2025-01-01T12:20:00Z","muestras":[
  {"resultado":"muestra_en_objetivo","observado":"2025-01-01T12:00:00Z","edadSegundos":660,"limiteSegundos":1800},
  {"resultado":"muestra_en_objetivo","observado":"2025-01-01T12:20:00Z","edadSegundos":60,"limiteSegundos":1800}
]}
JSON
```

Conservar las salidas de `bash deploy/aws-dev.sh panel recuperabilidad` en
orden de lectura, incluso las fallidas. También se admite un objeto con
`observado` e `instancias` por lectura, con el mismo arreglo reducido de
la consulta individual. Usar horas UTC con precisión máxima de milisegundos.
El análisis local no inicia consultas, tareas ni avisos.

Cada punto cuenta desde su observación. En el ejemplo, el primero tenía 11
minutos de antigüedad y el relevo tardó 20. Queda un minuto sin acreditar,
aunque las dos lecturas individuales entran en el límite. Se espera
`sin_cobertura`, `mayorHuecoMs` de 60 000 y salida 1.

- Exigir una lectura al inicio o antes y otra al final o después. Revisar
  `lecturaInicial` y `lecturaFinal` por separado de los huecos entre lecturas.
- `fuera_de_objetivo` identifica una lectura dentro de la ventana que ya
  excedía el máximo. `sin_medida` señala entradas inválidas, relojes futuros,
  registros duplicados, desorden o retroceso del punto.
- `serie_en_objetivo` solo cubre el intervalo declarado según los registros
  aportados. Conservar su procedencia y cotejar la actividad de cada negocio
  por separado. Falta acreditar la integridad, el cierre diario y la
  recuperación funcional en 900 s. Ningún resultado autoriza la apertura.

#### Cierre del día anterior como emergencia

Si no hay un punto sano más reciente, buscar el cierre verificado del día
anterior del mismo negocio en `America/La_Paz`. Usar la fecha y la versión
reales del cierre. No presuponer que existe un respaldo a medianoche. Si el
único punto sano más reciente ya supera 30 minutos, registrar el incumplimiento
y preservar ese punto para no perder aún más operaciones.

El [comparador local](../deploy/panel/recuperabilidad.cjs) recibe por entrada
estándar horas UTC y el mismo alias de negocio en los datos ya cotejados por
mantenimiento. Ejemplo sintético para el día 30 a las 18:00 en La Paz.

```bash
node deploy/panel/recuperabilidad.cjs --proponer <<'JSON'
{"negocio":"ejemplo","incidente":"2026-12-30T22:00:00Z","reciente":null,"cierre":{"negocio":"ejemplo","corte":"2026-12-30T03:59:00Z"}}
JSON
```

Con `reciente` se aporta el último punto sano en el mismo formato que
`cierre`. Solo un `null` explícito permite proponer el cierre anterior.
El ejemplo da `cierre_de_emergencia`, 64 860 s de exposición y salida 1.
La propuesta de emergencia nunca acredita el objetivo ordinario. Si faltan
datos válidos, detener la selección. El comparador no verifica por sí mismo
versiones, contenido o integridad, ni restaura, cambia conexiones o autoriza
la apertura. Antes de volver a operar, conciliar con el registro independiente
cobros, claves de venta, pagos, inventario, turnos, pendientes y revocaciones.
Preservar origen y copias y aislar el destino si hay diferencias.

### Supervisión por ventana de ensayo

El [supervisor de cortes](../scripts/supervisar-copias.js) coordina la
comprobación de dos negocios v30 y del control en una ventana de hasta
30 minutos. La función `verificar` debe tomar cada copia, verificar su versión
y su SHA-256, restaurarla sin tráfico y cotejar los inventarios. Debe comparar
las confirmaciones y revocaciones con una referencia independiente. Solo después
puede entregar el resultado al supervisor. Un campo `verificado` suministrado
por un navegador o la mera fecha de la última copia carecen de valor probatorio.

- Arrancar sin vigencia. Llamar a `siguiente` para preparar una ronda cada 90 s.
  Consultar `estado` antes de aceptar cada operación y en el control periódico.
  Usar el más antiguo de los tres instantes de corte. Una omisión explícita
  conserva la edad de la última ronda válida y un lote incompleto cierra la ventana.
- Ante una revocación, llamar a `invalidar` antes de modificar el acceso. Pausar
  la actividad y exigir otro corte íntegro. Contar el tiempo de la pausa y también
  la edad del corte anterior hasta que se compruebe su reemplazo. Una verificación
  tardía no corrige un intervalo ya superior al objetivo elegido.
- Si se pierde el proceso, faltan confirmaciones o se alcanza el límite,
  mantener la operación suspendida. No acreditar cobertura continua por volver
  a iniciar el supervisor. Cerrar y conciliar antes de reanudar. Para el tiempo
  de recuperación, contar desde el incidente hasta el primer cobro conciliado
  en cada negocio, incluyendo el aprovisionamiento y la conmutación.

El módulo no ejecuta comandos de nube ni intercepta las ventas de la aplicación.
Los procesos de respaldo del piloto siguen siendo independientes del supervisor.
El [ensayo de límites](../tests/continuidad/ventana.test.cjs) usa un reloj
simulado. Exigir una referencia durable de operaciones fuera del origen,
vigilancia independiente, costo aprobado y una recuperación funcional en
destino antes de aceptar los objetivos de 30 y 15 minutos. La ventana de
ensayo de 30 minutos sigue siendo un límite de sesión independiente del RPO.
Una ventana aislada no demuestra protección durante la jornada.

#### Comprobantes locales de D08

El [productor de comprobantes](../scripts/lib/comprobantes-copias.js) reúne el
control y dos operativas v30 sin depender del panel. `crearVigilancia` recibe un
plan fijo con los dos negocios en orden, clúster, definiciones, imagen por
digest, depósito y propietario. Para esta revisión se esperan 16 tablas y tres
registros en el control, y 62 tablas por operativa. El ensayo separado con
`plan.actividad` en `true` exige 63 tablas por operativa y la detección de
la señal al restaurar las dos. Revisar también el auditor externo al cambiar
de esquema o de inventario.

El perfil anterior se mantiene por defecto. Para la pareja actual, fijar
`plan.piloto` al alias independiente ya comprobado y `plan.negocios` a
los dos alias activos en orden, primero Cafetería y después el piloto.
El control restaurado debe tener 16 tablas y cuatro registros. La lectura
independiente de esa misma ronda proporciona además `padron`, cuatro
filas con `slug`, `estado` y `version`. Se exigen dos activos v30,
Tres Aromas suspendido v30 y un archivado. Cualquier cambio requiere
revisar el plan. El padrón completo no se publica en el acta.

La tarea de respaldo para este perfil ejecuta un respaldo por alias en
el orden fijado, con dos identificadores de ejecución y dos resúmenes
individuales. El mantenimiento general incluye al suspendido y no debe
confundirse con la prueba del par. Este verificador se probó localmente
con PostgreSQL aislado. Su uso en destino requiere contrastar también
la referencia independiente, el receptor y la versión del ejecutor.

- `obtenerTareas` debe vincular las tres tareas por el identificador de ronda,
  devolver fechas UTC con milisegundos y eventos completos en orden. Se exige
  salida cero, versión restaurada exacta, coincidencia de inventario, lectura
  del vecino durante cada restauración y retirada de las tres temporales.
  Reservar `null` para una omisión deliberada. Una salida incierta es un fallo.
- `leerReferencia` aporta los tres inventarios y las versiones cotejadas por
  otro canal. `abrirObjeto` debe respetar el propietario y la versión solicitados.
  Se compara el SHA-256 calculado al leer cada objeto con ambas fuentes.
  Los adaptadores del laboratorio simulan los servicios y conservan las
  referencias en memoria. Falta conectar el registro externo durable.
- En el laboratorio, llamar a `ronda` cada 90 s y consultar `estado` periódicamente.
  Los [umbrales](../scripts/lib/objetivos-recuperacion.js) del piloto avisan
  a los 25 minutos y suspenden la admisión sintética a los 29. Para repetir el
  perfil de cinco minutos, usar `plan.rpoMinutos = 5` e `iniciarAdmision(dir, 5)`.
  Ese perfil avisa a los 240 s y frena a los 290 s. El coordinador rechaza
  perfiles distintos. El reloj de la copia anterior
  sigue corriendo hasta publicar el relevo. `observadorActivo` debe confirmar
  de forma síncrona la presencia del observador. Una señal ausente, una marca
  de parada o una entrega perdida cierran la ventana. Si se revoca un acceso,
  invalidar antes del cambio y avisar también al observador.
- Para seguimiento externo usar un único productor y un directorio inicialmente
  vacío bajo un padre privado, ambos con modo 700. Se entrega por renombrado
  cada `ronda-NNN` con `acta.json` y `SHA256SUMS` en modo 600. El manifiesto
  permite detectar cambios. La confianza depende además del emisor y sus fuentes.
  Medir aparte la hora de recepción en el observador. El acta lleva
  `autoriza_operar=false`. La publicación no habilita ventas.

La [prueba PostgreSQL](../tests/integration/postgres-restore.test.js) requiere
una instancia desechable por socket privado. Con `D08_ENSAYO_LARGO=1` ejecuta
tres rondas en tiempo real a los 0, 180 y 270 s, con omisión a los 90 s. El
modo habitual ejecuta una. El ensayo usa datos sintéticos en reposo. Quedan
pendientes la vigilancia con actividad real, el control de admisión separado
y la recuperación integral en destino, también cuando el panel esté apagado.

#### Lectura de servicios y admisión en el laboratorio

El [lector de la ronda](../scripts/lib/lectura-copias-aws.js) usa el perfil
del ensayo para consultar ECS y CloudWatch Logs en Ohio. El coordinador
externo debe recibir el identificador de la ronda y devolver los tres ARN
exactos al terminar las tareas. Se consultan las salidas y los flujos de
registro del contenedor App. Un registro incompleto detiene la comprobación.
El cliente S3 de mantenimiento debe corresponder al mismo proyecto y región.
Se requieren propietario esperado, versionado y coincidencia de la política
con [la retención declarada](../deploy/s3-backup-lifecycle.json). Las lecturas
de objetos se limitan a las versiones exactas. No entregar este cliente, el
perfil ni permisos de mantenimiento a la aplicación.

En `coordinarEnsayo`, el proveedor independiente debe devolver la misma ronda,
los tres comprobantes en orden y los resúmenes del origen y de la restauración.
El [diario de ensayo](../tests/continuidad/README.md#diario-y-barrera-del-ensayo-d08)
compara pagos y accesos antes de admitir otro cobro sintético. El inicio es el
corte más antiguo y se mide hasta la recepción en el proceso independiente.
Si falla una petición o falta una confirmación, conservar la evidencia y
conciliar antes de volver a iniciar un ensayo. Ninguna interfaz habilita el POS.

La prueba del lector usa respuestas simuladas. El [ensayo con navegador](../tests/continuidad/README.md)
permite probar una réplica síncrona local o restaurar desde una copia física
después de perder el origen. Para conectar el piloto faltan el coordinador de
tareas autorizado, las fuentes independientes de ambas lecturas y la custodia
durable. Verificar también la política efectiva de las versiones y la
reversión. Una política declarada o una prueba local dejan estos puntos abiertos.

### Autorización de una base recuperada

**Instalación inicial.** Con el tráfico detenido, verifica que el registro
central vigente y cada base original coinciden con el inventario aprobado.
Guarda sus respaldos y verifica que las bases están en el mismo clúster.
Solo después, con autorización para ese entorno y la conexión de control
inyectada, ejecuta `npm run migrate:control` antes de renovar todos los
procesos de la aplicación. El primer paso fija las bases presentes por nombre
y OID, identifica la tabla central y asigna una generación por negocio. Una
base ausente queda sin autorización. Repetir la migración conserva los vínculos.
El alta ordinaria requiere crear primero la base y luego registrar el negocio.
Las sesiones emitidas por versiones anteriores requieren volver a ingresar.
La versión de las bases operativas se conserva.

**Cambio planificado en el mismo clúster.** Usa una base nueva y aislada,
creada desde un respaldo confiable. El ensayo de restauración elimina su
temporal. Para abrir otra base conserva la original y procede así.

1. Verifica integridad, versión, estructura, extensiones, restricciones y
   permisos. Suspende solo el negocio afectado en control. Detén sus procesos,
   drena las conexiones, comprueba colas de terminales y concilia pagos
   externos. Impide escrituras, cambios de esquema y uso de secuencias en
   ambas bases hasta terminar la conmutación.
2. Desde el repositorio usa `CONTROL_DATABASE_URL` con un rol de mantenimiento
   autorizado en las tres bases. El origen se toma del registro central. El
   primer comando compara y el segundo repite la comparación antes de cambiar
   el registro. Define `NEGOCIO` y `BASE_RECUPERADA` según el inventario aprobado.

   ```bash
   node scripts/autorizar-recuperacion.js "$NEGOCIO" "$BASE_RECUPERADA"
   node scripts/autorizar-recuperacion.js "$NEGOCIO" "$BASE_RECUPERADA" --apply
   ```

3. La herramienta bloquea escrituras en tablas ordinarias mientras compara
   todas las filas, el historial, secuencias, columnas, restricciones, índices,
   vistas y disparadores de usuario. Incluye tablas nuevas sin
   mantener una lista manual. Si falta el origen autorizado o hay diferencias,
   detén el cambio. Recupera una copia actual o concilia con evidencia independiente
   y repite la verificación. La herramienta no inventa ni reproduce operaciones.
4. Con `aplicado=true`, el registro apunta al destino, cambia la generación de
   acceso e invalida la fecha de respaldo anterior. El negocio sigue suspendido.
   Actualiza la conexión de ese negocio, verifica el destino y los permisos,
   genera un respaldo nuevo y valida revocaciones, dispositivos, turnos,
   saldos y stock. Con aprobación operativa, reactiva el negocio y exige
   nuevo ingreso. Comprueba continuidad del vecino. Para volver al origen
   anterior se exige el mismo procedimiento con los datos vigentes.

**Límites.** Los OID son locales al clúster. Evita restaurar sobre la base en
uso. Un reemplazo de filas en las mismas tablas, la restauración física del
clúster entero o un destino en otro clúster pueden conservar identificadores.
Esos casos y la pérdida del origen requieren una fuente externa vigente de
recuperación y un procedimiento independiente con el tráfico cerrado.
Una copia lógica de control con otro OID de tabla no habilita automáticamente
los negocios. Nunca uses una copia anterior del control como prueba de vigencia.

### Recuperación independiente de control_plane

El ensayo local de 21.03 recuperó por separado ocho tablas de control
sintético con ampliaciones. En AWS dev se observó una tabla pública con
tres registros, dos activos, y ausencia de `plataforma_migraciones`.
Usa como referencia el inventario del destino al momento del corte.
La retención de RDS se verificó en siete días. Queda pendiente el ensayo
independiente del control.

La tarea central de la [imagen candidata](AWS-DEV.md#imagen-y-permisos-del-ensayo-de-recuperación)
usa un rol distinto con permisos limitados a `control_plane/control-*.dump`.
El permiso de escritura exige AES256. El de lectura requiere una versión
concreta. Se inyectan la conexión de control y la de mantenimiento.
Los dos comandos siguientes quedan reservados para una intervención
autorizada tras el despliegue. Antes del segundo, toma la clave y el
VersionId del mismo evento `control_respaldado` y coteja los metadatos en S3.

```bash
bash deploy/aws-dev.sh backup-control --apply
bash deploy/aws-dev.sh restore-control "$clave" "$version" --apply
```

La restauración exige el inventario de control y una base nueva
`restore_control_plane_<uuid>`, excluye tablas operativas y contrasta el
contenido completo del corte. Verifica `temporal_eliminada` por nombre y OID
y `restauracion_verificada` con `coincide=true`. El ensayo se limita a lectura
de la copia y limpieza. Ningún panel se conecta a la temporal y ninguna sesión
recuperada puede usarse en este flujo. Un corte central y los cortes de los
negocios se realizan en transacciones independientes. Comprueba cada asociación
contra el inventario de la misma ventana antes de cambiar conexiones.

El responsable de continuidad debe preparar otra copia cifrada y versionada
del registro central, con sus propios permisos, integridad, custodia, retención,
RTO y RPO. El script de negocios excluye el control. Restaura el control sin
tráfico en un destino distinto, con el panel y las altas cerrados. Verifica
titulares, migraciones de plataforma, ampliaciones, inventario, planes,
asignaciones, suscripciones, altas, casos y auditoría. Concilia el corte con
cada operativa por identificador, nombre y versión, incluidas las suspendidas
y las altas incompletas. Verifica revocaciones sin reactivar sesiones antiguas.
Mide tiempos y pérdida, conserva origen y versiones y documenta la reversión.
Mientras falte esta aceptación, mantén cerrado el panel.

### Conciliación del registro restaurado en el mismo clúster

Al restaurar, PostgreSQL asigna un OID nuevo a la tabla `control_tenants`.
Las filas conservan el `registro_oid` original. Por seguridad, el POS ignora
esas filas aunque el inventario del corte coincida. Mantén intacta esa
comprobación. Una copia con cero negocios visibles requiere investigación.

El [conciliador](../scripts/conciliar-control.js) admite un caso acotado.
El control original sigue disponible y es fiable, las bases operativas son
las originales y la copia se restauró desde un corte verificado en el mismo
clúster. Requiere una ventana sin tráfico ni escritores, panel cerrado
(`PANEL_HABILITADO=false`), altas detenidas y copia sin acceso desde la web.
Nunca uses como destino la temporal de `restore-control`, que se elimina sola.
Revisa antes la procedencia del volcado, esquema, permisos, extensiones y
custodia. Solo un operador de mantenimiento puede ejecutar estos pasos.

1. Inyecta `CONTROL_DATABASE_URL` del original `control_plane` por el canal
   privado. La conexión debe permitir el cotejo y bloqueo de tablas en las
   bases implicadas. Reserva una conexión por base. La única escritura
   necesaria es sobre `registro_oid` en la copia. Identifica con `destino`
   la copia aislada ya restaurada, de nombre `copia_control_` seguido de 32
   dígitos hexadecimales en minúsculas. Confirma su identidad fuera del script.
2. Obtén el plan sin escribir. Contrasta `registros`, `bases` y `vinculada`
   con el inventario. En una copia recién restaurada se espera `false`.
   Guarda la `huella` en el registro privado de la intervención.

   ```bash
   node scripts/conciliar-control.js "$destino" --comprobar
   ```

3. Solo con autorización de esa copia y esa huella, aplica la reparación.
   El script repite el cotejo bajo bloqueo y actualiza las filas juntas.
   Verifica de nuevo el plan y comprueba por el registro de la aplicación
   los activos previstos, los suspendidos y los archivados. Repetir la
   aplicación sobre el mismo corte ya vinculado cambia cero filas.

   ```bash
   node scripts/conciliar-control.js "$destino" --apply "$huella"
   node scripts/conciliar-control.js "$destino" --comprobar
   ```

4. Si se autoriza deshacer la intervención antes de cambiar conexiones,
   conserva el aislamiento y utiliza la huella del mismo corte. Comprueba
   `vinculada=false`, cero activos visibles en la copia y origen intacto.

   ```bash
   node scripts/conciliar-control.js "$destino" --revertir "$huella"
   ```

El cotejo incluye el contenido de las tablas de control, salvo el OID de
registro que se repara, y la regla de activación de altas. Rechaza sesiones
centrales sin revocar, retos vigentes, vínculos mezclados y diferencias de
estado, generaciones o revocaciones. Para cada base presente comprueba el
nombre, OID, identidad de los usuarios, pertenencia de las filas de las
tablas con `tenant_id` e historial continuo de versiones. Dos bloqueos
independientes generan eventos de auditoría distintos aunque el estado
final coincida. Conserva ambos historiales y obtén un nuevo corte fiable.
Solo admite una base ausente si ya estaba archivada. Conserva las generaciones
de acceso y los estados. Ante discrepancia, bloqueo o confirmación incierta,
mantén la copia aislada y revisa el corte antes de volver a comprobarlo.

El procedimiento deja fuera el cambio de conexión del servicio, la pérdida
del original, la sustitución de bases operativas y la recuperación entre
clústeres. Esos escenarios necesitan su propia conciliación de identidad,
sesiones y escrituras posteriores. La [prueba de regresión](../tests/integration/postgres-vinculos-control.test.js)
usa controles mínimos y ampliados, dos operativas ficticias y PostgreSQL
por socket privado. La aceptación de D07 en destino sigue siendo independiente.

## Auditoría de objetos

`infra/bin/backup-audit.js` define el stack separado
`ProgramaCajasBackupAuditDev` en `us-east-2`. Antes de desplegar, compara su
síntesis con los stacks de red, RDS, ECS y respaldos. El trail
`programa-cajas-dev-backup-audit` es de **una sola región**, registra solo
data events de objetos del bucket de backups y entrega archivos y digests de
validación a `programa-cajas-dev-backup-audit-195920580707`, bajo
`cloudtrail/AWSLogs/195920580707/`. El destino tiene bloqueo público, propiedad
del bucket sin ACL, SSE-S3, bloqueo de SSE-C, TLS obligatorio y expiración de
objetos a los **90 días**. El stack tiene protección contra terminación y
conserva el bucket si se elimina el stack. No configura CloudWatch Logs ni
alertas. La validación de integridad produce digests, pero debe ejecutarse la
validación para comprobar que los archivos no cambiaron.

Selector avanzado final de `AWS::CloudTrail::Trail`:

```json
[{"Name":"TenantBackupObjects","FieldSelectors":[
  {"Field":"eventCategory","Equals":["Data"]},
  {"Field":"resources.type","Equals":["AWS::S3::Object"]},
  {"Field":"resources.ARN","StartsWith":["arn:aws:s3:::programa-cajas-dev-tenant-backups-195920580707/"]}
]}]
```

No filtra `eventName`, `eventSource`, `eventType` ni `readOnly`. Por tanto,
incluye `PutObject`, `GetObject`, `DeleteObject`, operaciones multiparte,
borrados por lotes y otros data events **si el ARN del objeto coincide**.
La [guía de CloudTrail para S3](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/logging-s3-data-events-governance.html)
describe eliminaciones de ciclo de vida con `eventType=AwsServiceEvent` y
`eventSource=s3lifecycle.amazonaws.com`, así como fallos de autenticación con
`eventSource=s3-authn-errors.amazonaws.com`. Este selector no excluye ninguno:
debe capturarlos cuando CloudTrail asocie el ARN del objeto a la solicitud.
Una solicitud malformada sin objeto identificable puede quedar fuera del
filtro por ARN; no se promete cobertura de todos los intentos de autenticación.
Un `AccessDenied` de una operación identificable conserva el nombre de API y
su `errorCode`. No uses el historial de eventos de la consola como prueba de
data events: consulta los archivos entregados al destino.

La política del destino concede a `cloudtrail.amazonaws.com` únicamente
`s3:GetBucketAcl` sobre el bucket y `s3:PutObject` sobre
`cloudtrail/AWSLogs/195920580707/*`, condicionados al ARN exacto del trail;
la escritura exige `s3:x-amz-acl=bucket-owner-full-control`. Mantiene una
denegación general de transporte no TLS. Los roles ECS y la política del
bucket de backups no cambian. La identidad que haga la prueba necesita
permisos propios sobre `audit-probe/*`; no se los concedas al servicio web.

### Costo y revisión antes del despliegue

La [tarifa publicada de CloudTrail](https://aws.amazon.com/cloudtrail/pricing/)
para data events entregados a S3 es USD 0,10 por 100.000 eventos, incluida la
primera copia. Supuesto mensual: 1.000 PUT, 10.000 GET, 100 DELETE, 500
eventos de ciclo de vida, 500 fallos de autenticación y 100 operaciones de
otros tipos = **12.200 eventos; USD 0,0122** de CloudTrail. Al mantener el
selector abierto, estos grupos adicionales importan para el costo. Cada
millón de eventos extra añade aproximadamente USD 1; un aumento de intentos
fallidos puede dominar la estimación.

Como supuesto adicional, 10 MB de logs nuevos por mes conservados 90 días
(30 MB en régimen estable) y hasta 1.000 PUT de archivos de log al mes cuestan
alrededor de USD 0,006 al mes si se usan USD 0,023/GB-mes y
USD 0,005/1.000 PUT. Total ilustrativo: **aproximadamente USD 0,02/mes**,
sin consultas, impuestos ni variaciones de volumen. Confirma precios y
consumo en [S3](https://aws.amazon.com/s3/pricing/) y AWS Settings > Billing
antes de desplegar. La auditoría conserva evidencia; las alertas por
eliminaciones u otros patrones requerirían recursos y costos adicionales.

### Comprobar la entrega tras un despliegue autorizado

Usa `aws` desde WSL y una identidad con permisos sobre el prefijo de prueba.
Estos comandos **escriben y eliminan objetos**; ejecútalos solo tras autorizar
el despliegue y la prueba. El bucket de backups tiene versionado: `DeleteObject`
sin `VersionId` crea un marcador, por eso la limpieza borra también ambas
versiones por ID y genera eventos de borrado adicionales.

```bash
export AWS_PROFILE=jairo-admin AWS_REGION=us-east-2
bucket=programa-cajas-dev-tenant-backups-195920580707
probe="audit-probe/$(date -u +%Y%m%dT%H%M%SZ)-$$/probe.txt"
printf 'auditoria de prueba\n' > scratch/audit-probe.txt
put_version=$(aws s3api put-object --bucket "$bucket" --key "$probe" \
  --body scratch/audit-probe.txt --server-side-encryption AES256 \
  --query VersionId --output text)
aws s3api get-object --bucket "$bucket" --key "$probe" scratch/audit-probe-read.txt
marker_version=$(aws s3api delete-object --bucket "$bucket" --key "$probe" \
  --query VersionId --output text)
aws cloudtrail get-trail-status --name programa-cajas-dev-backup-audit \
  --region us-east-2 --query '[IsLogging,LatestDeliveryError,LatestDeliveryTime]'
aws s3api list-objects-v2 --bucket programa-cajas-dev-backup-audit-195920580707 \
  --prefix cloudtrail/AWSLogs/195920580707/CloudTrail/us-east-2/ \
  --query 'Contents[].Key' --output text
read -r -p 'Clave de un archivo CloudTrail reciente de la lista: ' log_key
aws s3api get-object --bucket programa-cajas-dev-backup-audit-195920580707 \
  --key "$log_key" scratch/audit-cloudtrail.json.gz
gzip -dc scratch/audit-cloudtrail.json.gz | jq -r --arg key "$probe" \
  '.Records[] | select(.requestParameters.key == $key) |
   [.eventTime, .eventName, .userIdentity.type, (.errorCode // "ok")] | @tsv'
# Repite la lectura para los demás archivos entregados de la fecha si faltan eventos.
aws s3api delete-object --bucket "$bucket" --key "$probe" --version-id "$marker_version"
aws s3api delete-object --bucket "$bucket" --key "$probe" --version-id "$put_version"
rm -- scratch/audit-probe.txt scratch/audit-probe-read.txt scratch/audit-cloudtrail.json.gz
```

La entrega no es instantánea. Si falta un evento, verifica el selector con
`aws cloudtrail get-event-selectors --trail-name programa-cajas-dev-backup-audit
--region us-east-2`, el estado y el prefijo del destino antes de repetir.
[CloudTrail: selectores por bucket](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/logging-data-events-with-cloudtrail.html)
· [Identificación de solicitudes S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/cloudtrail-request-identification.html)
· [Validación de integridad](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-log-file-validation-intro.html).
