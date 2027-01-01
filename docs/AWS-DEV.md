# Pruebas en AWS dev

Ejecuta los comandos desde la raíz del repositorio en WSL.
Los scripts de despliegue usan `AWS_PROFILE=jairo-admin` y comprueban que el ARN
activo sea `arn:aws:iam::195920580707:user/jairo-admin` antes de operar.
La región del proyecto es `us-east-2`.
Si hay credenciales AWS exportadas que podrían prevalecer sobre el perfil, los
scripts abortan sin usarlas mediante `deploy/lib/aws-guard.sh`.

| Qué quiero hacer | Comando |
| --- | --- |
| Ensayar localmente la candidata 3.15.1 con el panel cerrado | `bash deploy/aws-dev.sh candidate test` |
| Comprobar dos aperturas privadas con el mismo control de laboratorio | `bash deploy/aws-dev.sh panel ventana` |
| Revisar en local la definición de tarea del panel persistente y sus plazos | `bash deploy/aws-dev.sh panel tarea-ventana` |
| Empaquetar el panel persistente sin publicar | `bash deploy/aws-dev.sh panel imagen-ventana` |
| Leer la antigüedad del último punto recuperable de desarrollo | `bash deploy/aws-dev.sh panel recuperabilidad` |
| Registrar una jornada autorizada de RDS en hora de La Paz | `bash deploy/aws-dev.sh panel jornada AAAA-MM-DD` |
| Generar sin desplegar la medición autónoma en Ohio | `bash deploy/aws-dev.sh vigilancia jornada AAAA-MM-DD` |
| Comprobar la plantilla de identidad sin acceder a AWS | `bash deploy/aws-dev.sh panel tarea-identidad` |
| Encender | `bash deploy/aws-dev.sh up` |
| Apagar | `bash deploy/aws-dev.sh down` |
| Ver estado, imagen, CPU, memoria y `PG_POOL_MAX` de ECS | `bash deploy/aws-dev.sh status` |
| Ver logs de los últimos 15 minutos | `bash deploy/aws-dev.sh logs` |
| Crear un tenant nuevo | `bash deploy/aws-dev.sh bootstrap panaderia "Panadería Central"` |
| Respaldar un tenant en S3 | `bash deploy/aws-dev.sh backup cafeteria` |
| Respaldar todas las bases operativas | `bash deploy/aws-dev.sh backup --all` |
| Migrar el esquema común de todos los negocios | `bash deploy/aws-dev.sh migrate --all` |
| Comprobar el bucket S3 | `bash deploy/aws-dev.sh backup-storage status` |
| Comparar el mantenimiento del piloto sin desplegar | `RESTORE_PAIR=piloto RESTORE_PILOT_SLUG="$piloto" RECOVERY_IMAGE_TAG=restore-3.13.3-r5 bash deploy/aws-dev.sh recovery diff` |
| Revisar la auditoría de objetos S3 sin desplegar | `bash deploy/aws-dev.sh backup-audit synth` |

`up --version X.Y.Z` despliega una versión específica. `down --yes` omite la confirmación de CDK. `logs 30` muestra los últimos 30 minutos. Pasa estas opciones después del subcomando correspondiente.

## Demo pública en ECS

[Abrir la demo de AdmiCash](https://demo.admicash.com/)

El stack `ProgramaCajasEcsDev` contiene dos servicios independientes de Fargate.
Cada uno reserva 0,25 vCPU y 512 MiB. Los negocios activos comparten el servicio
web. La suspensión de Tres Aromas conserva su base en RDS. El túnel entrega las
peticiones a Nginx en el puerto local 3000. La ruta normal llega a App en 3001.
Solo `demo.admicash.com` se dirige a `demo.cajas.internal:3200` por la red privada.
El túnel y la entrada dependen del servicio web. Si la demo está apagada, su
subdominio devuelve 503 y los negocios siguen disponibles.

La entrada compartida de esta revisión responde 404 con `no-store` para
`panel.admicash.com` antes de reenviar la solicitud. También descarta
`X-Panel-Ingress` en las peticiones a negocios y demo. El panel necesita
una entrada exclusiva autorizada incluso si se habilita en la aplicación.
No cambies la validación del puerto público del panel para aceptar el 3001.

En el dominio público, `demo` está reservado para este servicio. El comando
`bootstrap` comprueba el nombre antes de lanzar la tarea. El alta del panel
y el registro del servidor también lo validan. El ejemplo `demo.localhost`
y el dominio interno de las visitas conservan su nombre.

La demo tiene un grupo de seguridad propio que permite la entrada por 3200
desde el grupo de la aplicación. La tarea no recibe secretos de producción,
permisos de aplicación ni el grupo que accede a RDS. El rol de ejecución
descarga la imagen y entrega registros. Next.js solo se conecta al PostgreSQL
local de la visita y tiene el correo desactivado.

Solo se admite un visitante a la vez, con acceso automático de propietario
ficticio. Otra visita recibe 503 mientras la plaza está ocupada. Las pestañas
del mismo perfil comparten cambios. PostgreSQL usa almacenamiento efímero
de Fargate, fuera de RDS y sin respaldos. La copia se elimina al cerrar sesión,
tras unos diez minutos sin peticiones, al cumplir 25 minutos o al detener la tarea.
Cerrar la pestaña no libera inmediatamente la plaza. Los archivos descargados
permanecen en el equipo. La caducidad de una visita no apaga el servicio.

### Operación independiente

| Acción | Comando |
|---|---|
| Ver ambos servicios | `bash deploy/aws-dev.sh demo state` |
| Encender solo la demo, con autorización | `bash deploy/aws-dev.sh demo on` |
| Apagar solo la demo y perder la visita, con autorización | `bash deploy/aws-dev.sh demo off` |

Los comandos on y off ajustan el número de tareas de DemoService a uno o cero.
La plantilla omite el número deseado de la demo para conservarlo en las
actualizaciones. Un stack nuevo inicia ambas tareas. El apagado general
`bash deploy/aws-dev.sh down` elimina el stack completo y detiene RDS.
Los comandos `demo up`, `demo status` y `demo down` pertenecen al antiguo
stack EC2. No uses `demo up` para encender este servicio.

### Mando de la demo desde el panel privado

El mando queda deshabilitado sin configuración. La [prueba local](../tests/unit/demo-titular.test.js)
inyecta en memoria la sesión, las respuestas del servicio y la comprobación
web. Con autorización, ejecutar `node --test tests/unit/demo-titular.test.js`.
La prueba no necesita red, credenciales ni un servicio desplegado.

Para una ventana futura autorizada, verificar previamente en AWS Settings
la región del proyecto en **View all projects → Overview → Additional Info → Region**
y el plan y el límite de gasto en **Billing**. Mantener el mando cerrado si
el destino difiere de Ohio o falta la autorización de gasto.

1. Contrastar las salidas `ClusterName`, `DemoServiceName` y `ServiceName` de
   `ProgramaCajasEcsDev`. El nombre de la demo debe comenzar por
   `ProgramaCajasEcsDev-DemoService` y ser distinto del servicio de cajas.
   Verificar el ARN largo completo de la demo por un canal independiente.
2. La [plantilla de permisos](../deploy/panel/permisos-demo.json) queda sin aplicar.
   Completar `<SufijoCluster>` y `<SufijoDemo>` con lo que sigue a los
   prefijos ya escritos. El ARN resultante debe coincidir por completo con
   el verificado en el paso 1, sin comodines. Revisar el rol de tarea exclusivo
   del panel. Solo debe poder consultar y actualizar ese servicio. Excluir
   el servicio web, el control de tareas individuales y la creación de recursos.
   `ecs:UpdateService` permite más cambios que ajustar la cantidad. El
   [adaptador del panel](../server/repositories/demo-titular.repo.js) limita
   cada cambio al clúster y servicio fijados y a una cantidad de cero o uno.
   No entregar las credenciales del rol a otros procesos.
3. La integración requiere AWS CLI v2 en `/usr/local/bin/aws`, credenciales
   temporales del rol de tarea por la URI relativa de ECS y acceso HTTPS
   a ECS en Ohio y a `https://demo.admicash.com/api/health`. Esta fase deja
   pendientes la preparación de la imagen y la configuración del entorno.
4. En el proceso privado de producción con `PANEL_HABILITADO=true` y origen
   `https://panel.admicash.com`, dejar `PANEL_DEMO_SIMULADA` sin definir,
   fijar `PANEL_DEMO_SERVICIO_ARN` al mismo ARN de la plantilla y
   `PANEL_DEMO_TITULAR_ID` al UUID aprobado del titular. Mantener ambas
   variables fuera de la web de cajas. No trasladar `PANEL_INVENTARIO` al
   proceso web. Cada acción exige la sesión central, CSRF, `negocios.leer`
   y la coincidencia con ese titular. El navegador solo envía CSRF y la orden.

En **Negocios → Demo independiente**, encender genera cargos y apagar corta
la visita y descarta sus datos temporales. Confirmar cada operación. El
panel comprueba el ARN devuelto y vuelve a leer el servicio tras el cambio.
Usar **Comprobar demo** hasta confirmar el resultado. No hay consultas
periódicas que mantengan abierta la sesión.

| Estado | Qué hacer |
| --- | --- |
| Apagada | Las cantidades deseada, activa y pendiente están a cero. Se puede encender. |
| Iniciando o Apagando | Esperar y volver a comprobar. Se rechazan órdenes repetidas o inversas. |
| Disponible | Hay una tarea activa, ninguna pendiente y la web responde correctamente. Se puede apagar. |
| Sin confirmar | Comprobar antes de repetir. Una orden sin respuesta pudo aplicarse. Si solo falla la web y la tarea está estable, aún se puede apagar. |

El bloqueo de órdenes simultáneas abarca el proceso único de la ventana.
Evitar operar a la vez por consola u otra vía. **Salir** comprueba de nuevo
la demo y avisa si sigue encendida o si la parada está sin confirmar.
Se puede cancelar la salida para apagarla. Cerrar la pestaña, cerrar la
sesión o dejar vencer la ventana no detiene la demo.

**Parada independiente con el panel cerrado.** Con autorización y tras
comprobar el destino, ejecutar `bash deploy/aws-dev.sh demo off`.
Verificar con `bash deploy/aws-dev.sh demo state` que la fila de
`DemoServiceName` tiene cero tareas deseadas y activas y que el servicio de
cajas conserva su estado. Si se pierde la respuesta, consultar el estado
antes de repetir. Evitar `down` y `demo down` en este procedimiento.

### Comprobar y publicar

La entrada de la demo resuelve el servidor privado en un grupo de Nginx con memoria compartida. La imagen requiere Nginx 1.27.3 o posterior para actualizar el DNS mediante `resolve`. En los ensayos sin red, el destino fijo de bucle local sustituye al nombre y a la opción de resolución. El origen privado del panel admite TLS 1.2 y 1.3.

Para comprobar solo la [entrada compartida](../deploy/demo/entrada.conf),
usa una copia aislada en Linux con Node y Nginx en el PATH y sin salida
de red. Desde la raíz ejecuta `node --test --test-concurrency=1 deploy/demo/entrada-d.test.cjs`.
La prueba usa un socket privado y dos servidores HTTP locales. Comprueba
que el panel no llega a ninguno de ellos y que los negocios siguen
disponibles al detener el servidor de demostración.

Estas comprobaciones son locales. En un entorno que ya tiene dos servicios,
la actualización de la entrada requiere una imagen con etiqueta nueva,
un plan revisado y autorización específica. Conserva el digest anterior
para la reversión. El comando `demo split` se reserva para la separación inicial.

1. Verifica el destino con `bash deploy/aws-dev.sh demo verify`. Para el ensayo
   instala Chromium de Playwright en `.playwright-browsers` o configura
   `PLAYWRIGHT_BROWSERS_PATH`. Las imágenes base y sus identificadores están
   en [operar.sh](../deploy/demo/operar.sh) y [separada.sh](../deploy/demo/separada.sh).
2. Con autorización, ejecuta `bash deploy/aws-dev.sh demo test-split`. El ensayo
   limita CPU y RAM, sustituye DNS privado por loopback y comprueba rutas,
   cobro, administración, cupo, cierre y reinicio de datos sin acceder a AWS.
3. Para la separación inicial, `bash deploy/aws-dev.sh demo split` publica los
   artefactos ensayados mediante `deploy/push-ecr.sh`, valida el conjunto de
   cambios y lo ejecuta si solo añade la infraestructura de demo y actualiza
   la tarea y el servicio web previstos. No repitas este comando para encenderla.
4. Verifica las páginas de acceso de los dos negocios. Con la plaza libre,
   `PLAYWRIGHT_BROWSERS_PATH="$PWD/.playwright-browsers" node deploy/demo/verificar.cjs https://demo.admicash.com separada`
   ensaya dos visitas sucesivas, con una venta ficticia, y cierra ambas.

## Separación de la conexión del POS

El campo de Secrets Manager para la web es `POS_CONTROL_DATABASE_URL`.
El contenedor lo recibe como `CONTROL_DATABASE_URL`. Migración, respaldo
y recuperación siguen leyendo el campo anterior del secreto de aplicación.
El rol de tarea del POS solo debe resolver los secretos operativos de los
negocios. El rol de ejecución de ECS lee el secreto completo para inyectar
los campos elegidos. Restringir también quién puede registrar definiciones
y pasar ese rol. El panel conserva su conexión independiente y cerrada.

1. Verifica la copia y restauración de control y las dos bases, los permisos,
   el propietario de las tablas y la ausencia de políticas previas. Obtén el
   [plan SQL](../deploy/panel/rol-pos.cjs) con `bash deploy/aws-dev.sh panel plan-pos`.
   El plan crea `admicash_pos_web` sin ingreso. Requiere autorización para
   aplicar los permisos y habilitar la seguridad por fila en el historial
   de soporte y los eventos. Las políticas permiten los perfiles de web
   identificados en el plan y el propietario mantiene la copia completa.
   Revisar estos permisos antes de incorporar otros ejecutores o renombrar roles.
2. En una versión separada del secreto existente conserva cada campo y añade
   una conexión TLS al mismo control con credencial propia. Usa un ejecutor
   privado para fijar la contraseña, habilitar el ingreso y comprobar
   los permisos efectivos con una conexión nueva. El [ensayo aislado](../tests/entrada-panel/rol-pos.cjs)
   cubre la lectura del directorio, soporte del comercio, notas internas
   ocultas y denegación de permisos de titular. Nunca ejecutarlo en el piloto.
3. Tras verificar la versión exacta y comprobar que el original sigue vigente,
   mueve `AWSCURRENT` y marca esa versión con `POS_VERIFICADO`. La orden
   `up` exige ambas etiquetas en la misma versión. Revalidar después de
   cada rotación. Si falta el campo, la web no recurre al propietario.
4. Antes de reemplazar la web, compara la fecha de la credencial del túnel
   con el arranque de la tarea sana. Si la credencial cambió después, comprueba
   en privado que corresponde al túnel de los negocios. La tarea anterior
   puede seguir conectada con una versión distinta. La etiqueta `AWSPREVIOUS`
   tampoco garantiza que sea la última versión que funcionó. Evita detener
   la tarea sana y mantén separados los secretos de los túneles temporales.
5. Con autorización independiente, compara la plantilla y sustituye únicamente
   la referencia de conexión de la web. Vigila el servicio y ambos comercios.
   Ante un fallo, conserva las copias, el panel cerrado y la revisión sana
   anterior. La reversión al acceso anterior recupera privilegios elevados.
   Antes de abrir el panel, confirma la revisión efectiva y la retirada de
   tareas anteriores. La restauración de una base requiere volver a verificar
   los roles, las concesiones y las políticas por separado.

Después del plan del POS, sigue la [preparación de custodia](SEGURIDAD.md#custodia-de-emergencia-del-titular).
El control de desarrollo tiene dos políticas de historial y cuatro de eventos.
El rol `admicash_panel_custodia` queda sin inicio de sesión. El titular y el
POS conservan sus conexiones separadas. No inyectes las claves de custodia
en las tareas web. La instalación de los permisos no activa la recuperación
ni el panel. Contrasta los privilegios con el inventario después de restaurar.

## Candidata 3.15.1 con el panel cerrado

La revisión 24 de ECS usa las etiquetas inmutables `v3.14.0` y
`build-demo-entrada-3-14-0`. Conserva sus imágenes para una posible reversión.
Para volver a esa pareja usa su revisión de fuentes y su comprobante.
El script de 3.15.1 rechaza `up --version 3.14.0` para evitar mezclar entradas.
La candidata incorpora la interfaz de `c3235df` (PR #40) y corrige el empaquetado de sus imágenes de marca.

Esta actualización parte de la demo ECS ya separada. Usa la web `v3.15.1`
y la entrada `build-demo-entrada-3-15-1`. Conserva la demo `build-demo-ecs-split-1`
y la revisión de mantenimiento desplegada. La entrada de la separación
inicial sigue teniendo su propia etiqueta. No repitas `demo split` para actualizarla.

La [selección de fuentes](../deploy/lib/fuentes-web.sh) exige que el logotipo,
el icono y el símbolo optimizados estén en Git. La huella incluye los tres
archivos y el script que los selecciona. Si cambia alguno, el comprobante
anterior deja de ser válido. Puedes [verificar el empaquetado local](PRUEBAS.md#imágenes-en-copias-aisladas-de-la-aplicación)
antes de iniciar el ensayo con contenedores.

1. Comprueba el destino, Docker Desktop en WSL y la revisión de fuentes.
   Tras autorizar el ensayo ejecuta `bash deploy/aws-dev.sh candidate test`.
   El [ensayo](../deploy/lib/candidata.sh) comprueba la identidad, construye
   ambas imágenes para Linux amd64 y usa una sesión sintética en contenedores
   sin salida a Internet ni puertos publicados. La compilación puede descargar
   dependencias públicas. No se conecta a las bases de los negocios.
2. El [control HTTP](../deploy/lib/comprobar-candidata.cjs) exige que la entrada
   rechace el panel, la web mantenga el panel deshabilitado y los dos dominios
   de prueba conserven la ruta de salud con la demo ausente. Las comprobaciones
   de caja, acceso del titular y recuperación requieren sus propios entornos.
3. Al terminar se conservan las dos imágenes locales y el comprobante
   `scratch/candidata-v3.15.1.txt` con la huella de fuentes y los dos identificadores.
   Conserva la misma revisión y el mismo motor de Docker para publicar.
   Si cambia la pareja, detente y revisa las diferencias antes de repetir.
4. **Solo con autorización de publicación y presupuesto para ECR**, usar
   `bash deploy/push-ecr.sh v3.15.1` y después
   `bash deploy/push-ecr.sh build-demo-entrada-3-15-1`. Ambos comandos exigen
   el comprobante, publican por identificador sin reconstruir y cotejan el
   digest remoto. Si una etiqueta ya existe, compara su digest antes de seguir.
   Nunca reemplaces una etiqueta publicada ni uses una pareja incompleta.
5. Con las dos imágenes publicadas y permiso de lectura en Ohio, ejecutar
   `bash deploy/aws-dev.sh candidate diff`. Comprueba las huellas y el
   prefijo desplegado, sintetiza en modo estricto y compara esa misma
   plantilla con la pila mediante `--method=template`. Conserva la salida
   en el directorio privado indicado. Puede contener referencias internas.
   No crea un conjunto de cambios ni inicia RDS o tareas.
6. Antes de autorizar el cambio de servicio, revisar el plan y las huellas de
   las versiones anterior y candidata. Exigir que la demo siga a cero, el
   túnel se conserve sin ALB y que no cambien las bases, secretos, permisos
   ni tareas de mantenimiento. `up` ejecuta el despliegue. Para esta versión
   comprueba previamente la pareja publicada, el túnel y la demo apagada.
   No usarlo como comprobación de lectura.

El mínimo saludable de la demo se fija en el 50 % que ya tenía la pila.
Se omite `desiredCount` para respetar el encendido o apagado existente.
La web conserva su mínimo del 100 %. Desde la revisión 24 solo se esperan
cambios en las imágenes de App y Entrada. App debe mantener `PANEL_HABILITADO=false`.
Si aparecen otros cambios, detenerse y revisar el alcance.

Si falla una caja, el túnel o el cierre del panel, suspender el cambio y
mantener una denegación central explícita. Restaurar con autorización la
revisión compatible y comprobar las dos cajas. La entrada anterior necesita
una denegación exterior verificada si carece del cierre local del panel.
No usar `down` para revertir. La apertura del panel sigue siendo independiente.

## Sonda de acceso al panel

La [entrada de ensayo](SEGURIDAD.md#entrada-privada-de-ensayo) es independiente
de las imágenes de la web y de Nginx. Solo devuelve estados HTTP. No contiene
Next.js ni clientes de base de datos. No inicia una sesión de AdmiCash.

Con autorización para Docker y lectura de identidad, desde WSL y con la
pareja local 3.15.1 ya comprobada, ejecutar `bash deploy/aws-dev.sh panel test`.
El comando verifica el destino, las fuentes y las huellas de la pareja antes de
[extraer el entorno de Node](../deploy/panel/ensayar.sh) de la imagen local.
El [Dockerfile](../deploy/panel/Dockerfile) parte de una imagen vacía. Compila
sin descargas y ensaya el proceso como usuario sin privilegios, con sistema de
archivos de solo lectura y sin red externa. El resultado es una imagen local
sin etiqueta. No se publica en ECR ni se altera el servicio de las cajas.

### Comprobar el origen del panel en laboratorio

Con autorización local, ejecutar `bash deploy/aws-dev.sh panel origen` desde la
raíz de una copia aislada, sin salida a Internet, credenciales ni archivos de
entorno. Requiere Node.js 22, las dependencias del proyecto, OpenSSL y Nginx
con TLS y `auth_request`. El comando usa dobles de AWS y Docker para los casos
de publicación y no consulta servicios. No inicia PostgreSQL ni el navegador.

El [ensayo de entrada](../tests/entrada-panel/entrada.test.cjs) monta la
[plantilla de laboratorio](../deploy/panel/origen.conf) con una identidad
sintética y dos tramos HTTPS. El [conector simulado](../tests/entrada-panel/origen.cjs)
sustituye el protocolo que envíe el cliente por el de la conexión recibida.
En el segundo tramo comprueba el certificado del origen para `panel.admicash.test`.
El ensayo espera dos errores en Nginx al usar una autoridad equivocada y al
detener la sonda. Ambos deben impedir el reenvío a la aplicación. La entrada
privada debe devolver 403 si el protocolo original falta, se repite o difiere
de `https`. Ninguna solicitud central debe llegar al POS.

La sesión de la aplicación y su cierre requieren el [recorrido privado](SEGURIDAD.md#aplicación-detrás-de-la-entrada-de-ensayo)
en otra copia con PostgreSQL desechable. Para una futura prueba autorizada
en destino, verificar que solo esté conectado el conector previsto y que
el nombre del certificado coincida con el [nombre de origen del túnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/origin-parameters/).
Mantener la verificación TLS activa con una autoridad de confianza y validar
el protocolo del visitante. La ruta HTTP local de la sonda de D02 no sirve
para este recorrido. Conservar la entrada compartida y su 404 del panel.

### Paquete temporal de identidad

Con autorización para las pruebas de Docker y la limpieza local, se puede
ejecutar `bash deploy/aws-dev.sh panel paquete` en WSL. Requiere el comprobante
de la candidata y las imágenes locales de web, entrada, PostgreSQL y Nginx
que comprueba el [lanzador](../deploy/panel/paquete.sh). La comprobación de
identidad de AWS precede a la prueba. El contenedor de ensayo usa una red
aislada, sistema de archivos de solo lectura y almacenamiento volátil.

- El [montaje](../deploy/panel/Dockerfile.ensayo) reutiliza la web compilada
  y añade el [arranque temporal](../deploy/panel/temporal.cjs), el verificador
  y Nginx. Antes de iniciar PostgreSQL y con el panel apagado, comprueba
  la reserva de nombres en el alta y el rechazo de las rutas del POS.
  Solo prepara el control de identidad en un PostgreSQL nuevo.
- El [caso de prueba](../tests/entrada-panel/paquete.cjs) viaja por la entrada
  estándar. Usa las acciones del servidor compilado, dos sesiones de prueba,
  una autoridad temporal y claves de Access simuladas. No requiere el celular.
- Ante un fallo, conservar la salida filtrada y revisar la fase afectada.
  Una prueba completa conserva la imagen local e imprime las huellas. El
  comando no etiqueta, publica ni modifica tareas o rutas.

La autorización de laboratorio no se extiende a una tarea en Ohio.
Mantener el panel compartido apagado y el registro del piloto fuera del ensayo.

### Entrega de la imagen de identidad

El [selector de imágenes](../deploy/panel/publicacion.sh) fija por separado
el manifiesto del paquete de identidad y el de la sonda. Los seis archivos
del ensayo de identidad se comprueban en el orden del lanzador. Desde la raíz,
su huella se obtiene con
`sha256sum deploy/panel/{Dockerfile.ensayo,temporal.cjs,origen.conf,entrada.cjs} tests/entrada-panel/paquete.cjs deploy/panel/paquete.sh | sha256sum`.
Tras un cambio de material, conservar la evidencia anterior y actualizar
la pareja de huellas solo con un nuevo ensayo autorizado.

1. Con permiso de lectura, usar `bash deploy/aws-dev.sh panel plan-identidad`.
   Comprobar proyecto y región, huellas, repositorio inmutable y ausencia
   explícita tanto de la etiqueta como del manifiesto en ECR.
2. Con autorización de publicación y gasto, usar en WSL
   `bash deploy/push-ecr.sh build-panel-identidad-6aac16650dd78525`.
   Repite el plan, etiqueta la imagen local exacta, la comprueba y la sube.
   Exige el mismo manifiesto con una única etiqueta en ECR. Ante un error
   o una interrupción, consultar primero el estado remoto. Este comando
   conserva la imagen local y no compila ni inicia servicios.
3. Tras retirar la ruta temporal, verificar la denegación del panel, los
   dos negocios y la parada de la tarea. Con permiso de lectura, usar
   `bash deploy/aws-dev.sh panel retirada-identidad`. Esta orden solo
   coteja la política del repositorio, la huella y la etiqueta remotas.
   Funciona aunque falten las fuentes originales. Comprobar por separado
   la propiedad de la publicación y la ausencia de usos en ECS, incluidos
   despliegues en curso. Detenerse ante discrepancias.
4. Con autorización expresa de borrado, repetir el cotejo inmediatamente
   antes de retirar solo `build-panel-identidad-6aac16650dd78525`.
   Comprobar la respuesta, la ausencia de la etiqueta y del manifiesto,
   y la conservación de las imágenes de web, entrada, demo y mantenimiento.
   Ninguna de las dos órdenes de lectura elimina recursos.

Para ensayar ambos procedimientos con AWS y Docker simulados, ejecutar
`node --test --test-concurrency=1 tests/entrada-panel/publicacion.test.cjs`
en una copia sin red y con autorización de pruebas. La estimación de costo
de la sonda de D02 corresponde a otra imagen y otra tarea.

### Tarea temporal de identidad

La [plantilla de CloudFormation](../deploy/panel/tarea-identidad.json)
define cinco recursos para una ventana de D01, D03 y D04 en Ohio. Incluye
un grupo de seguridad, dos secretos inicialmente vacíos, un rol de ejecución
y una definición de tarea. No crea un servicio ni ejecuta la tarea.

En una copia aislada con dependencias de desarrollo y autorización de pruebas,
`bash deploy/aws-dev.sh panel tarea-identidad` ejecuta
`node --test --test-concurrency=1 tests/entrada-panel/{publicacion,tarea-identidad}.test.cjs`.
La [prueba local](../tests/entrada-panel/tarea-identidad.test.cjs) carga la
plantilla con CDK y comprueba sus recursos, permisos, imágenes, volúmenes
y dependencias. Comprueba la sintaxis de los programas internos sin ejecutarlos.
La simulación no valida el proyecto de AWS ni la configuración del túnel.

**Antes de solicitar la ventana en desarrollo**

- Revisar la plantilla y la confianza de IAM, las huellas del paquete y del
  conector, el proyecto, VPC, subred, región, costo puntual y retirada. El rol
  de ejecución permite leer la imagen de ECR y los dos secretos de esta pila.
  Los contenedores carecen de rol de aplicación. Mantener las credenciales
  y la red de las cajas fuera de la tarea. No usar parámetros de reemplazo
  de comandos, sesiones de ECS Exec ni reintentos automáticos.
- La tarea propuesta usa Fargate Linux x86_64, 0,5 vCPU y 2 GiB. Calcular
  también dirección IPv4, red, secretos, imagen y posibles escaneos. Exigir
  autorización de costos y limpieza antes de crear recursos. El identificador
  de VPC se aporta mediante `Vpc`. Al lanzar la tarea, asociar **solo**
  el grupo `Salida` de la pila. La definición por sí sola no fija esa asociación.
  No hay reglas de entrada. Se permite salida IPv4 por TCP 443 y TCP/UDP 7844.
- Usar una autoridad de certificación temporal y un certificado de servidor
  para `panel.admicash.com` firmado por ella. Entregar a `CaPublicaDer`
  únicamente el certificado **público** de la autoridad en DER codificado
  en base64. Los parámetros de la pila son visibles. La clave privada de
  la autoridad queda fuera de AWS y del proyecto.
- Tras crear la pila, completar por un canal privado los dos secretos antes
  de lanzar la tarea. El de identidad contiene la configuración de
  [PANEL_ENSAYO](SEGURIDAD.md#identidad-temporal-del-ensayo), incluido el
  certificado del servidor y su clave. El de túnel solo contiene el token
  de un conector exclusivo. No incluir valores en comandos ni informes.

**Arranque y criterio de parada**

1. El contenedor auxiliar `Preparar` usa el usuario 0 sin capacidades Linux
   añadidas y con todas las capacidades predeterminadas retiradas. No recibe
   secretos. Comprueba los directorios vacíos, fija permisos y escribe la
   autoridad pública. El volumen de trabajo se monta en `/tmp` del panel.
   El [almacenamiento temporal de Fargate](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/bind-mounts.html)
   tiene un ciclo de vida distinto del almacenamiento en memoria del laboratorio.
2. El panel requiere salida correcta del auxiliar. Se ejecuta como usuario
   70 y comprueba por HTTPS el certificado, el nombre y el rechazo 403 de
   una solicitud sin identidad. Este rechazo verifica la entrada privada.
   El ingreso del titular y la recuperación se comprueban aparte.
3. El conector espera el estado saludable del panel. Solo monta la autoridad
   en lectura. Antes de dirigir el nombre exacto, comprobar que existe un
   único conector, que Access sigue limitado al titular y que se admiten
   los [parámetros de origen](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/origin-parameters/).
   El destino previsto es `https://127.0.0.1:8443` con `originServerName`
   igual a `panel.admicash.com`, `caPool` igual a `/confianza/ca.pem`,
   `noTLSVerify` en falso y sin sustituir Host. Si el conector no acepta la
   autoridad o el nombre, detenerse y conservar la validación TLS.
4. Coordinar la invitación de cinco minutos desde el alta y el vencimiento
   absoluto de treinta minutos como máximo. Comprobar la identidad de ambos
   comercios antes, durante y después. Ante una anomalía o antes de vencer,
   retirar la ruta y el DNS exactos de prueba. Conservar Access y el comodín,
   comprobar el 404 tras Access y confirmar la continuidad de los dos negocios.
   Vigilar la tarea incluso si no llega a estar saludable.
5. Confirmar que la tarea terminó. Tras verificar propiedad y autorización,
   retirar el túnel vacío y la pila del ensayo. La retirada de la pila elimina
   los dos secretos sin recuperación. Verificar la limpieza y seguir el
   [procedimiento de la imagen de identidad](#entrega-de-la-imagen-de-identidad).
   El vencimiento de la entrada no retira rutas, pila ni imágenes.

### Publicación puntual y comprobación de retirada

Para D02, el [control de la sonda](../deploy/panel/publicacion.sh) fija el manifiesto
ensayado y la huella conjunta del Dockerfile, la entrada, el auxiliar de
empaquetado y la prueba de la imagen. Se calculan desde la raíz con
`sha256sum deploy/panel/{Dockerfile,entrada.cjs,ensayar.sh} tests/entrada-panel/sonda.test.cjs | sha256sum`.
Si cambian las fuentes o el manifiesto, repetir el ensayo autorizado y revisar
las dos huellas juntas. El prefijo `build-panel` queda reservado. Una etiqueta
fuera de las dos previstas o un segundo argumento detienen el proceso. La
[prueba de publicación](../tests/entrada-panel/publicacion.test.cjs) usa
ejecutables simulados de AWS y Docker.

1. **Lectura previa.** Con permiso para consultar Ohio, usar
   `bash deploy/aws-dev.sh panel plan`. Exige etiquetas inmutables y ausencia
   explícita de la etiqueta y el manifiesto. Una denegación detiene el plan.
2. **Publicación.** Solo tras aprobar costo y retirada, ejecutar desde WSL
   `bash deploy/push-ecr.sh build-panel-sonda-37b32d2a182f3815`. Repite las
   comprobaciones, etiqueta la imagen por su identificador local, comprueba
   la referencia antes de enviarla y contrasta el manifiesto y la única
   etiqueta en ECR. No compila la web ni ejecuta una tarea. Si se interrumpe
   el envío, revisar ECR antes de decidir si hace falta otra operación.
3. **Lectura tras el ensayo.** Con el acceso restablecido y la tarea detenida,
   usar `bash deploy/aws-dev.sh panel retirada`. Contrasta el manifiesto
   remoto aunque ya no esté la imagen local. Comprobar aparte que ninguna
   tarea o servicio utiliza la imagen y que corresponde a esta ventana.
   Detenerse si hay otras etiquetas, discrepancias o dudas de propiedad.
4. **Retirada autorizada por separado.** Solo para esta etiqueta y con el
   perfil y el destino comprobados, el comando previsto es
   `aws ecr batch-delete-image --profile jairo-admin --region us-east-2 --repository-name programa-cajas --image-ids imageTag=build-panel-sonda-37b32d2a182f3815`.
   Eliminar la [última etiqueta](https://docs.aws.amazon.com/AmazonECR/latest/APIReference/API_BatchDeleteImage.html)
   retira la imagen. Verificar que la respuesta no tenga fallos, que la
   etiqueta y el manifiesto hayan desaparecido y que sigan intactas las
   imágenes de la web y la entrada. Ningún subcomando de `panel` borra recursos.

**Estimación para una sola ventana en Ohio.** Con las
[tarifas regionales de ECS](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonECS/current/us-east-2/index.json)
y [una IPv4 pública](https://aws.amazon.com/vpc/pricing/), 30 minutos de
Fargate Linux x86 con 0,25 vCPU y 0,5 GB cuestan unos 0,00867 USD.
Dos [secretos](https://aws.amazon.com/secrets-manager/pricing/) durante una
hora, diez llamadas y 0,185 GB de [ECR](https://aws.amazon.com/ecr/pricing/)
durante una hora añaden unos 0,00119 USD con un mes de 720 horas. Base
aproximada de 0,01 USD antes de tráfico, registros, escaneos, impuestos y
créditos. No es un tope. La duración facturable incluye el arranque. Se
presupone la red existente, sin crear NAT, balanceador ni servicio permanente.
Dejar los dos secretos y la imagen un mes añadiría unos 0,82 USD de
almacenamiento. La estimación de ECR usa como referencia el tamaño local.

### Condiciones de una ventana de desarrollo

Estas instrucciones corresponden exclusivamente a la sonda de D02. Para
D01, D03 y D04 seguir la [tarea de identidad](#tarea-temporal-de-identidad).

1. Preparar una tarea temporal aislada con el conector y la sonda en la misma
   tarea para que se comuniquen por loopback. No compartir el rol de aplicación
   del POS, sus credenciales ni su grupo de acceso a RDS. No publicar puertos.
   El [rol de tarea](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-iam-roles.html)
   es común a los contenedores de esa tarea. El conector de prueba necesita su
   propio túnel. Reutilizar el token de los negocios añadiría una réplica al
   túnel que atiende sus solicitudes.
2. Inyectar desde Secrets Manager en la sonda únicamente `PANEL_SONDA_CONFIG`.
   Debe ser un objeto JSON con cuatro campos. `equipo` es la etiqueta del equipo
   de Cloudflare, sin esquema ni dominio. `audiencia` es la etiqueta AUD exacta
   de la aplicación de Access. `titular` es la dirección autorizada exacta.
   `vence` es un entero en segundos Unix UTC, futuro y a 30 minutos como máximo.
   No incluirlos en la imagen, argumentos, repositorio o registros. El mismo
   vencimiento rige tras reiniciar. No se aceptan claves públicas locales en
   este modo. El token del túnel solo corresponde al conector.
3. Conservar el comodín y el 404 del panel en la entrada compartida. Proteger
   exclusivamente el nombre exacto con Access, sin excepciones. La ruta del
   ensayo debe conservar Host y HTTPS y llegar a `http://127.0.0.1:3100`.
   Guardar el estado anterior del DNS y del túnel. El
   [tablero de Cloudflare](https://developers.cloudflare.com/tunnel/concepts/routing/)
   puede crear un registro DNS al añadir una ruta. No duplicar uno existente.
4. Antes, durante y después, comprobar los dos negocios y su identidad.
   Exigir identificación del visitante anónimo. Solo el titular autorizado
   debe recibir 204 en `/verificar-entrada`. Mantener 404 en la raíz, el POS y
   la plataforma. Ante una discrepancia, restaurar la configuración previa.
5. Retirar la ruta y cualquier registro creado solo para el ensayo **antes**
   de detener la tarea o alcanzar `vence`. Mantener Access y el comodín.
   Comprobar el 404 tras identificar al titular y la continuidad de los dos
   comercios. Si la sonda expira con la ruta todavía activa, el conector podría
   devolver un error de origen. El vencimiento no restaura DNS ni limpia
   recursos. Confirmar la retirada del entorno temporal y sus permisos.

Este comando local no crea la tarea, el túnel, secretos ni rutas. Una prueba
en Ohio requiere revisar previamente su costo, responsable, ventana, permisos
y retirada, con autorización específica para cada servicio.

### Panel por ventanas con datos persistentes

El titular eligió conservar la identidad y la auditoría en Ohio y usar el panel
durante un máximo de 30 minutos por apertura. Sigue vigente el límite de
0 USD adicionales al mes en cargos fijos. El siguiente comando solo ejecuta
el laboratorio local. Requiere una orden expresa para probar con bases
desechables, WSL, Node y sus dependencias instaladas, PostgreSQL con
`pg_config`, OpenSSL, Bubblewrap y espacios de nombres de usuario.

```bash
bash deploy/aws-dev.sh panel persistente
```

El [lanzador local](../deploy/panel/probar-persistente.sh) descarta el entorno
del operador, aísla la red y crea en memoria un control, dos registros activos
v30 y el archivado v11. El propietario de la prueba usa un socket local.
El rol de la web conecta por TLS con verificación de nombre y CA. El
[ensayo](../tests/entrada-panel/persistente.test.cjs) usa un conector local
simulado, la sonda con firma sintética de Access y acciones de servidor con
cabeceras y cookies simuladas. Conserva durante las dos aperturas el mismo
control, titular, factor, reservas, claves, comercios y eventos. En la primera
fija una fecha y suspende Cafetería. Detiene la ventana manualmente sin cerrar
sesión. En la segunda rechaza la sesión previa, exige un nuevo TOTP, recupera
la suspensión y fecha, renueva, reactiva y espera el vencimiento. Tres Aromas
conserva su estado. En ambos cierres comprueba que los dos puertos rechazan
conexiones y que las sesiones quedaron revocadas. También ensaya la pérdida
del bloqueo y el rechazo de aperturas simultáneas. Deben quedar cero
conexiones adicionales antes de detener PostgreSQL. Al salir se libera la
memoria temporal. Ejecutar el archivo de Node suelto omite la integración.

#### Contrato del arranque

1. El [módulo de arranque](../deploy/panel/persistente.cjs) recibe un control
   ya instalado y un titular activo. El proceso padre mantiene
   `PANEL_HABILITADO=false`. El alta privada inicial, la inscripción y la
   recuperación tienen procedimientos separados. El arranque nunca migra,
   crea usuarios, concede permisos ni repara datos. El procedimiento de
   [revisión del rol](SEGURIDAD.md#rol-del-panel-y-lectura-del-directorio-recuperado)
   sigue siendo obligatorio.
2. Mantener fuera de la copia de la base un inventario aprobado y privado
   con el servidor exacto, los UUID del titular y de los tres registros
   y la huella SHA-256 de los 32 bytes de la clave de sesión seguidos de los
   32 de TOTP. La huella debe proceder de la preparación inicial validada.
   Nunca recalcularla automáticamente con los valores recibidos al arrancar.
   Conservar ambas claves en custodia independiente del respaldo. No usar
   valores del POS. La marca de proxy cambia en cada apertura.
3. Proporcionar la URL privada del rol exclusivo para `control_plane`, ruta
   absoluta de la CA y vencimiento Unix en segundos. El módulo comprueba
   el destino, permisos, inventario y una reserva disponible como mínimo.
   Los tres vínculos de registro deben corresponder al control actual. No
   lee bases de las cajas ni certifica sus asociaciones físicas o migraciones.
   Si cambia el inventario, revisarlo antes de adaptar el contrato del piloto.
4. Se retiene una conexión exclusiva mientras dure la ventana. El
   [bloqueo de sesión](https://www.postgresql.org/docs/16/explicit-locking.html#ADVISORY-LOCKS)
   impide otra apertura que use el mismo protocolo. Computar esa conexión,
   los pools de la web y los posibles solapamientos en D12. No usar un
   intermediario que cambie de conexión entre transacciones.
5. Usar **Salir** antes de detener la tarea cuando sea posible. En el cierre
   ordinario el supervisor corta la entrada, termina la web y revoca las
   sesiones y los retos de ingreso del titular por la conexión exclusiva
   antes de soltarla. Una caída de control o parada forzada puede impedir la
   revocación. Una sesión sin revocar de los últimos 30 minutos o cualquier
   reto vigente impiden reabrir. Esperar al vencimiento o tramitar una
   revocación autorizada. Conservar las filas y las claves del titular.

#### Integración de la ventana privada

El [adaptador de entrada](../deploy/panel/ventana.cjs) se ejecuta en un
proceso independiente. Usa el control ya preparado y conserva el bloqueo
de sesión mientras atiende solicitudes. Comprueba la conexión cada cinco
segundos. Cierra ante fallo del proceso web, de Nginx o del control, al
vencer la ventana o al recibir la señal de terminación. Un fallo al empezar
también debe liberar el bloqueo.

En la red privada de la tarea, Next escucha en `127.0.0.1:3001`, la
comprobación de Access en `127.0.0.1:3100` y Nginx en
`https://127.0.0.1:8443`. Solo el último es destino del conector. Usar
el nombre TLS exacto del panel y la CA correspondiente, con verificación
del certificado. Antes de la aceptación, Next debe redirigir al panel y
el frontal debe rechazar una solicitud sin identidad. No asignar puertos
públicos. La marca del proxy se genera de nuevo en cada ventana.

El proceso padre recibe dos entradas privadas separadas. No pegarlas en
comandos, archivos de configuración, informes ni variables de la web.

* `PANEL_INVENTARIO` contiene el contrato independiente aprobado, con
  `host`, `titular`, `cafeteria`, `tresaromas`, `archivo` y `huella`.
  Es la referencia del paso 2. Revisar su procedencia por separado.
* `PANEL_VENTANA` contiene `url` limitada al control,
  `claves` con las dos claves estables del panel, `acceso` con equipo,
  audiencia y titular de Access, y `tls` con certificado, clave y CA del
  origen. Los campos de estos dos últimos objetos se llaman `equipo`,
  `audiencia`, `titular` y `certificado`, `clave`, `ca`, respectivamente.
  La CA de PostgreSQL procede de la imagen. El token del túnel pertenece
  exclusivamente al conector. Si la configuración antigua contiene `vence`,
  se rechaza. Conservar cualquier límite anterior al preparar la apertura
  por separado. Ni las claves ni el inventario se regeneran por apertura.

Para [probar el recorrido](../tests/entrada-panel/ventana.cjs) desde WSL
se necesita el mismo entorno aislado de `panel persistente`, Nginx con
el módulo de autorización HTTP en PATH y Chromium de Playwright en la
caché local. `bash deploy/aws-dev.sh panel ventana` compila una copia sin
red exterior y utiliza dos comercios ficticios, una firma local de Access
y un certificado efímero. Debe rechazar una clave TLS incorrecta, comprobar
los dos negocios, una fecha persistente y el rechazo de la cookie de la
primera apertura. La primera parada es manual y la segunda por vencimiento.
Exigir el cierre de Next y Nginx y cero conexiones adicionales.

#### Verificar la pantalla del titular en un control desechable

Preparar la [vigencia manual de ensayo](SEGURIDAD.md#vigencia-manual-en-control-de-ensayo)
con ambos negocios activos, el titular de prueba y el frontal HTTPS de
`panel.admicash.test` en loopback con certificado de confianza. Aislar la
red externa. Usar una sesión sintética de Playwright o suministrar al
proceso de prueba `PANEL_E2E_USUARIO`, `PANEL_E2E_PASSWORD` y
`PANEL_E2E_CODIGO` de un solo uso. No guardar estos valores en archivos,
argumentos o trazas. Con autorización y el laboratorio ya abierto, ejecutar
`PANEL_E2E_LAB=1 npx --no-install playwright test tests/e2e/panel-titular.spec.js --workers=1`.
El [caso de Chromium](../tests/e2e/panel-titular.spec.js) cambia la fecha
de Cafetería, suspende, renueva y reactiva en el control de prueba. Verificar
la recarga, el rechazo de cada cambio fuera del inventario y el 404 de
auditoría. Una omisión no acredita el recorrido.

Para incluir la demo en ese recorrido, iniciar el proceso privado del
laboratorio con `NODE_ENV=test`, `PANEL_HABILITADO=true`,
`PANEL_ORIGEN=https://panel.admicash.test`, `PANEL_DEMO_SIMULADA=true`
y `PANEL_DEMO_TITULAR_ID` igual al UUID del titular sintético. Dejar
`PANEL_DEMO_SERVICIO_ARN` sin configurar. El simulador mantiene el estado en
memoria y sustituye tanto ECS como la consulta web. Cada arranque del proceso
comienza con la demo apagada. Con autorización, ejecutar
`PANEL_E2E_LAB=1 PANEL_DEMO_SIMULADA=true npx --no-install playwright test tests/e2e/panel-titular.spec.js --workers=1`.
Comprobar el rechazo de un destino añadido a la petición, el ciclo completo,
la pérdida de respuesta y los avisos al salir y apagar. Sin la opción de
simulación, el recorrido original exige que los mandos estén ocultos.

Dejar `PANEL_COMPROBAR_WEBS` sin configurar en el laboratorio. Solo en una
ventana autorizada del panel de producción, el valor `true` habilita la
consulta HTTPS de `/api/health` en `cafeteria.admicash.com` y
`tresaromas.admicash.com`. La pantalla muestra la hora de La Paz al
comprobar. **Sin comprobar** indica que falta una lectura fiable. El
resultado web no acredita sesiones de caja ni determina el acceso comercial.

Con Docker y la identidad de desarrollo comprobados, la orden
`bash deploy/aws-dev.sh panel imagen-ventana` verifica las dos imágenes
locales, construye sin red de compilación y exige que la imagen rechace
arrancar sin los datos privados. Solo conserva la imagen local. No pasa
por los comandos de publicación del ensayo de identidad desechable.

#### Tarea privada por apertura en Ohio

**Solo preparación local.** La [definición](../deploy/panel/tarea-ventana.json)
queda sin aplicar. Con autorización local, `bash deploy/aws-dev.sh panel tarea-ventana`
ejecuta `node --test --test-concurrency=1 tests/entrada-panel/tarea-ventana.test.cjs`.
Comprueba plazos, permisos, orden de arranque y salida independiente del
temporizador. La prueba local no valida CloudFormation en destino.

**Decisión de costo pendiente.** El presupuesto admite **0 USD fijos
adicionales al mes**. La plantilla exige declarar `CosteFijoAdicionalUSD`
sin valor predeterminado y solo acepta cero. Esa declaración no comprueba
la factura. No proponer instalar la definición hasta que el titular valide
el cálculo completo, su evidencia y el gasto variable por apertura.

| Partida que revisar aun con la tarea apagada | Evidencia necesaria |
| --- | --- |
| Tres secretos exclusivos y custodia de las claves | Confirmar los ARN existentes y el costo incremental. Con la estimación anterior de dos secretos por unos 0,80 USD/mes, tres nuevos supondrían unos 1,20 USD/mes antes de llamadas y excederían el límite. |
| Imagen del panel, copias y registros | Contrastar el tamaño adicional facturable en ECR, análisis, retención, espacio en control, respaldos y cualquier registro. |
| Access, segundo factor, túnel y red | Confirmar cobertura del plan vigente y ausencia de nuevas cuotas. No añadir NAT, balanceador, zona ni servicio permanente. |

Las cifras anteriores son orientativas. Revisar tarifas y consumo efectivos
con autorización. Si falta evidencia o cualquier partida añade cuota, mantener
cerrado. Evitar compartir secretos con el POS para reducir el costo. Presupuestar
aparte Fargate Linux x86 de 0,5 vCPU y 2 GiB, descarga de imágenes, IPv4,
conexión, llamadas, tráfico, parada y posible tiempo de RDS. El plazo de
acceso no limita por sí mismo la factura.

**Preparación previa y separada.** Confirmar Ohio en AWS Settings →
View all projects → Overview → Additional Info → Region y comprobar el plan,
el límite y el consumo en Billing. Contrastar la identidad del proyecto
según el inicio de esta guía. Exigir revisión de la definición, las imágenes
por digest, la [identidad definitiva y la custodia](SEGURIDAD.md#identidad-persistente-y-recuperación-independiente),
el rol SQL y la restauración antes de cualquier autorización de apertura.

- La definición contiene un grupo sin entrada, un rol de ejecución y una
  familia de tarea. No cambia RDS, DNS ni las reglas del POS. Revisar la
  VPC y `GrupoControl` del servidor exacto. La salida TCP 5432 solo apunta
  a ese grupo. Validar por separado el permiso desde `Salida` en el grupo
  de control. Si falta, la apertura queda bloqueada. Las demás salidas
  previstas son TCP 443 y TCP/UDP 7844.
- El gestor privado suministra los valores a Secrets Manager fuera de la
  consola. Referenciar exclusivamente los ARN completos de inventario,
  configuración y conector bajo `programa-cajas/dev/panel/`. Contrastar
  versiones aprobadas y acceso independiente a la custodia. Solo el
  certificado **público** de la CA del origen se entrega en DER base64
  como `CaPublicaDer`. La clave de esa CA se conserva fuera de la tarea.
  El rol de ejecución puede leer los tres secretos completos. Restringir
  el registro de revisiones, la ejecución con reemplazos y el paso del rol.
  Los contenedores carecen de rol de tarea y de permisos para manejar la demo.
- Reservar un túnel independiente para `panel.admicash.com`. Exigir Access
  para el titular exacto en todas las rutas, MFA en el proveedor de identidad,
  audiencia verificada en el conector y JWT comprobado de nuevo en el origen.
  Usar `https://127.0.0.1:8443`, `originServerName=panel.admicash.com`,
  `caPool=/confianza/ca.pem`, `noTLSVerify=false` y Host sin reemplazar.
  Conservar el comodín y el 404 central de la entrada de cajas. Mantener
  la ruta privada cerrada hasta una autorización específica.

**Procedimiento de consola para la fase final, sujeto a autorización.**

1. Confirmar que la revisión aprobada está disponible, que no hay tareas
   pendientes o activas de esta familia ni conectores previos y que control
   es recuperable. Registrar la hora UTC límite y el responsable de parada
   con acceso independiente a ECS y al túnel. Verificar Cafetería y Tres Aromas.
2. En el clúster previsto de ECS elegir **Ejecutar nueva tarea**, familia
   `programa-cajas-dev-panel-ventana`, revisión exacta, Fargate Linux y
   cantidad **1**. Elegir la subred revisada con salida y solo el grupo
   `GrupoExclusivo`. Verificar la necesidad y el costo de IPv4 pública.
   Dejar deshabilitado ECS Exec. Evitar servicios, programación, relanzamientos
   y sustitución de comandos. Si el permiso tiene una hora de fin anterior,
   indicar solo en **Preparar** la variable no secreta `PANEL_VENCE` con
   el menor límite UTC en segundos Unix. También usarla si la autorización
   empieza antes de la preparación. Nunca copiar claves, URL privadas,
   invitaciones, tokens ni valores de secretos en la consola.
3. `Preparar` fija el menor de ese tope y 30 minutos desde su inicio.
   Con dos minutos o menos de margen se rechaza el arranque. Escribe una
   sola vez el plazo y la CA en el volumen temporal. `Respaldo` y `Panel`
   leen el mismo plazo. El primero arranca sin secretos y sigue su propio
   reloj. El segundo verifica el control, Next y el rechazo HTTPS 403 sin
   identidad. Solo entonces puede iniciar `Conector`. Los tres son esenciales
   y el reinicio está desactivado. Esperar un único conector y exigir
   contraseña y TOTP de AdmiCash además de Access. Si la tarea se demora,
   falla o hay duda sobre su estado, detenerla por su ARN antes de reintentar.
4. Para terminar antes, usar **Salir** y **Detener tarea** sobre el ARN
   anotado, incluso si la web no responde. Cerrar la pestaña o la sesión
   deja corriendo la tarea. El panel inicia su salida **120 s antes del
   límite**. Si queda bloqueado, `Respaldo` sale **60 s antes** para que ECS
   detenga la tarea. El plazo de parada de cada contenedor es de 10 s.
   Si falla la automatización, el responsable debe denegar el acceso por
   el borde, aislar el túnel exclusivo y detener esa tarea por consola.
   Vigilar también las fases de preparación y descarga, anteriores al reloj.
5. Antes del límite, verificar desde fuera `STOPPED` en la tarea, en el panel
   y en el conector, cero reemplazos y cero conexiones en el túnel exclusivo.
   Comprobar que el ingreso central es inaccesible, Access se mantiene y
   las dos cajas siguen atendiendo. El apagado no retira DNS. Si se autorizó
   una ruta temporal, restaurar su estado previo y comprobar el 404 tras
   Access. Ante anomalías mantener cerrado y registrar el incidente. Guardar
   solo revisión, tiempos, resultado y referencia de la tarea. Evitar
   `down`, cambios de servicio y operaciones sobre el conector de las cajas.

#### Condiciones pendientes en Ohio

El [contrato de vigencia manual](SEGURIDAD.md#vigencia-manual-en-control-de-ensayo)
es exclusivo del laboratorio. En producción el verificador SQL exige siete
tablas y el arranque rechaza permisos de vigencia. El ensayo usa ocho tablas.
Antes de considerar la apertura del piloto falta conciliar el esquema, los
roles y los permisos del titular en una intervención autorizada. No activar
el modo de pruebas ni ampliar concesiones para sortear esa comprobación.

En una revisión autorizada de desarrollo, desde WSL con Docker y el perfil
del proyecto, ejecutar `bash deploy/aws-dev.sh panel recuperabilidad`. Hace
una lectura de la instancia prevista y compara su último punto recuperable
con la hora local. Verificar la sincronización del equipo. Si la antigüedad
supera 1 800 segundos (30 minutos), la respuesta es incompleta o la consulta falla, el
comando termina con error. Una muestra dentro del objetivo no acredita
continuidad, restauración funcional ni recepción de avisos por la guardia.
La [comprobación](../deploy/panel/recuperabilidad.cjs) no crea alarmas,
envía correos ni inicia una recuperación. El límite de recuperación integral
se mantiene en 900 segundos. Para comparar una muestra archivada con el
objetivo histórico de cinco minutos, pasar el mismo JSON reducido por entrada
estándar a `node deploy/panel/recuperabilidad.cjs --cinco-minutos`. Consultar
la [selección de emergencia](RESPALDOS_S3.md#cierre-del-día-anterior-como-emergencia)
si falta un punto sano reciente. No habilitar tareas adicionales ni una réplica
permanente por este cambio de criterio.

#### Medición de una jornada de RDS

Con autorización de lecturas repetidas en Ohio, usar
`bash deploy/aws-dev.sh panel jornada AAAA-MM-DD` desde WSL y sustituir la
fecha por el día de La Paz que se va a medir. Iniciar durante el día anterior,
antes de las 23:55. Mantener el equipo despierto, el reloj sincronizado, la
sesión de AWS vigente y Docker disponible. El proceso queda en primer plano.
No requiere encender el panel. No inicia copias ni programa una segunda jornada.

El [recolector](../deploy/panel/medir-jornada.cjs) invoca la consulta de
recuperabilidad cinco minutos antes de la apertura y después cada cinco
minutos hasta la medianoche siguiente. Prevé 290 intentos con verificación
de identidad en cada uno. La frecuencia de observación es independiente de
la revisión de los cambios de cada negocio y del RPO de 30 minutos.

El archivo privado `scratch/d08-jornadas/AAAA-MM-DD.json` guarda el índice
de cada intervalo observado y la muestra reducida o un valor nulo si falló.
Para reanudar tras una interrupción, repetir el mismo comando en el mismo
directorio. Un bloqueo impide dos ejecuciones simultáneas en el mismo árbol.
No se reconstruyen lecturas perdidas. Dos errores consecutivos interrumpen
la medición para revisar el acceso. Después del último intervalo, repetir la
orden solo evalúa la evidencia guardada. Conservar el archivo y el resumen.
El resultado distingue lecturas vencidas, ausencia de medida y huecos de
cobertura. Incluso con la jornada cubierta queda por demostrar la recuperación
por negocio y el cobro conciliado de ambas cajas.

#### Medición de una jornada desde Ohio

El registro local del 31/12/2026 carecía de muestras iniciales a las 14:01.
Para el **1 de enero de 2027** se desplegó la pila separada
`ProgramaCajasD08Medicion20270101` en Ohio. No iniciar otro recolector
para esa fecha. No se necesita una computadora encendida para esta vía.
El vigilante de copias por actividad es un servicio distinto.

La orden siguiente genera la plantilla local sin operar AWS.

```bash
bash deploy/aws-dev.sh vigilancia jornada 2027-01-01 | sha256sum
```

Con autorización de otra jornada, verificar antes el proyecto, el día, el
gasto y la ausencia de otra agenda. Revisar el conjunto de cambios.
Se crean dos roles independientes, un grupo de horarios, un horario,
una función Lambda, su configuración de reintentos y el grupo de registros.
El [horario de Scheduler](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-scheduler-schedule.html)
usa UTC con límites explícitos. Solo admite 290 posiciones, de las 23:55
del día previo a las 00:00 del siguiente, hora de La Paz. Se utiliza la
[hora prevista](https://docs.aws.amazon.com/scheduler/latest/UserGuide/managing-schedule-context-attributes.html)
para identificar cada intervalo y la hora posterior a la respuesta para
medir la antigüedad. El invocador queda limitado al grupo y a la función.

La función reserva cada posición mediante la creación exclusiva de un flujo
en `/aws/lambda/D08Jornada20270101`. Cuenta con lectura de estado para
una instancia y escritura en ese grupo. No tiene acceso a datos del POS,
secretos ni respaldos. Ante repetición, demora de cinco minutos, cambio de
instancia, retención inferior a siete días o estado distinto de disponible,
la posición no aporta una lectura válida. Los registros caducan a los
14 días. La agenda deja de invocar al superar la fecha final. La pila
permanece para revisar la evidencia y sus permisos.

Al terminar, leer todas las páginas de CloudWatch Logs con prefijo
`posicion/`. No mezclar el flujo `prueba`, los flujos de sistema ni otra
jornada. Proporcionar por entrada estándar un arreglo JSON con un elemento
por evento, `flujo` igual a `logStreamName` y `registro` igual a su mensaje
JSON ya interpretado. No filtrar duplicados ni descartar fallos.

```bash
node deploy/continuidad/jornada-rds.cjs resumen 2027-01-01 < "$eventos_privados"
```

Exigir las 290 posiciones sin errores, ambos extremos, cero huecos y
resultado `serie_en_objetivo`. Verificar aparte las copias de cada negocio,
la atención de las alertas y la recuperación hasta el primer nuevo cobro
conciliado en ambas cajas. Para interrumpir el ensayo, deshabilitar solo
la agenda de esa fecha con autorización y conservar la evidencia. No
modificar la vigilancia de copias ni el panel.

#### Lecturas programadas con el conector

Alternativa al proceso continuo para una jornada autorizada. Usa una sola
copia del proyecto en WSL y mantén el equipo despierto, Docker operativo,
la sesión de AWS vigente y el reloj sincronizado. Se necesita la misma
carpeta privada en cada ejecución. No ejecutar `panel jornada` en paralelo.
La reserva y el modo quedan en `scratch/d08-jornadas/`. No borrar ni
reemplazar estos archivos durante la jornada.

Elegir una vía **antes** de reservar cada intervalo. Si se dispone del
conector oficial de operaciones de AWS, seguir los pasos 1 a 5. Si solo
está disponible el conector de documentación y está autorizado el acceso
desde WSL, conservar el horario del paso 1 y sustituir los pasos 2 a 4
por una única invocación en el intervalo correspondiente.

```bash
node deploy/panel/medir-jornada.cjs --intervalo AAAA-MM-DD
```

La orden reserva primero la misma posición que el conector. El script
`panel recuperabilidad` comprueba Docker y la identidad del proyecto antes
de consultar RDS en Ohio una sola vez, sin paginación ni reintentos.
Guarda solo el resultado reducido. Si falta la sesión, se interrumpe el
proceso o la respuesta llega fuera del intervalo, queda un fallo. Nunca
repetir la lectura por la otra vía. Avisar al vencer el acceso y detener
el bloque tras dos fallos seguidos. La renovación de la sesión es personal.
Aplicar el paso 5 al terminar la jornada con cualquiera de las dos vías.

1. En hora de La Paz, el primer bloque se programa a las 23:51 previas.
   Cada bloque cubre desde el minuto 55 de su hora programada hasta el 50
   de la siguiente, con una lectura cada cinco minutos. Esperar hasta cada
   intervalo. Si el agente comienza tarde, omitir los intervalos pasados.
   El bloque 25 mide a las 23:55 y a las 00:00 finales y termina. Son 290
   posiciones desde el índice 0 hasta el 289, incluidas ambas medianoches.
2. En cada intervalo comprobar `docker info` y ejecutar
   `node deploy/panel/medir-jornada.cjs --reservar AAAA-MM-DD` con la fecha
   objetivo, incluso al cruzar medianoche. Solo una reserva exitosa habilita
   una consulta. Conservar el índice y el vencimiento UTC devueltos. Si ya
   existe, falta WSL, hay un bloqueo o falló el comando, omitir la consulta.
3. En AWS MCP, con la región us-east-2, comprobar la identidad STS contra
   la documentada en esta guía. Si difiere, detenerse. Consultar una vez
   `DescribeDBInstances` para `programa-cajas-dev-db`. Confirmar que las dos
   operaciones tuvieron éxito y que hay exactamente una instancia. Conservar
   solo el identificador, el estado, los días de retención y el instante
   `LatestRestorableTime`. Tomar la hora UTC tras la respuesta. Ante error
   conservar la reserva vacía, sin reintentos. Con dos fallos consecutivos
   detener el bloque y avisar para revisar el acceso.
4. Antes de caducar el intervalo ejecutar
   `node deploy/panel/medir-jornada.cjs --registrar AAAA-MM-DD` con un único
   JSON por entrada estándar. Usar estos seis campos exactos.

   | Campo | Valor |
   | --- | --- |
   | `indice` | Número entero de la reserva |
   | `observado` | Hora real de la lectura UTC con milisegundos y sufijo Z |
   | `id` | DBInstanceIdentifier |
   | `estado` | DBInstanceStatus |
   | `dias` | BackupRetentionPeriod como número |
   | `punto` | LatestRestorableTime en UTC |

   Una medición vencida se registra y sale con código 1. No repetirla. Una
   interrupción deja una muestra nula. El archivo de resultados omite el
   identificador y cualquier dato de conexión. Una reserva incompleta impide
   aceptar la jornada, incluso si las lecturas adyacentes cubren el tramo.
5. Tras el último intervalo ejecutar
   `node deploy/panel/medir-jornada.cjs --resumen AAAA-MM-DD`. El resumen
   es local. Registrar errores, omisiones, ambos extremos, mayor hueco y
   lecturas fuera de límite. Ningún resultado habilita la apertura.

#### Capacidad de conexiones

Para dimensionar las conexiones contar la conexión exclusiva del supervisor
y el grupo compartido de la aplicación. Las consultas del registro y de
identidad solicitan explícitamente hasta cinco conexiones. No deducir el
máximo efectivo del valor de `PG_POOL_MAX` por sí solo. Medir también
con ambas cajas activas y durante una sustitución de la web.

**Medición del 28 de diciembre de 2026 en desarrollo, web revisión 24.**
De 79 conexiones máximas, 5 estaban reservadas. Con el rol de mantenimiento
se abrieron y liberaron seis conexiones adicionales de lectura antes y
después de restaurar una copia aislada del control. Queda medir la carga
simultánea con el titular y las dos cajas en uso.

La siguiente estimación parte de [los límites por proceso](EVIDENCIA_RDS_ECS_DEV.md#conexiones).
Supone un proceso por tarea web, cinco conexiones de control, tres por
cada uno de los dos negocios y una sola tarea de panel con seis conexiones
(una exclusiva y cinco compartidas). Se apartan otras doce para operaciones.

| Escenario | Web | Panel | Operaciones | Total previsto | Margen sobre 74 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Una tarea web | 11 | 6 | 12 | 29 | 45 |
| Dos tareas web durante una sustitución | 22 | 6 | 12 | 40 | 34 |

Recalcular antes de añadir negocios, procesos o réplicas. Contrastar el
margen con las conexiones efectivas de los demás clientes del control.

Falta verificar la integración con el control del piloto y la tarea
independiente con el panel como [contenedor esencial](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task_definition_parameters.html),
sin relanzamiento, y comprobar desde fuera que terminó. La terminación no
retira DNS, secretos ni imágenes. Prever retirada independiente y comprobada.
Conservar Access para el titular, validación de la identidad en el origen,
TLS, el comodín de los negocios y el 404 de la entrada compartida.

El tope de tiempo limita el acceso. El costo depende también del arranque,
la parada, la red y el almacenamiento. Antes de contratar, resolver la
custodia de largo plazo sin generar un cargo fijo adicional y comprobar la
facturación del artefacto, los registros y los secretos temporales. No
reutilizar la tarea de identidad desechable ni el rol de las cajas. Mantener
cerrado el panel hasta verificar las trece condiciones en destino con sus
reversiones y obtener la decisión explícita de apertura.

## Un día de pruebas

La tarea web reserva 0,25 vCPU y 512 MiB. Las tareas puntuales de migración y respaldo usan 0,5 vCPU y 1024 MiB. Consulta el tamaño desplegado con `bash deploy/aws-dev.sh status`.

1. Ejecuta `bash deploy/aws-dev.sh up`.
2. Con el túnel configurado, abre `https://cafeteria.admicash.com`. Si una
   entrada en `hosts` de Windows interfiere con el dominio, retírala para usar
   el DNS público. En un entorno sin túnel, `up` muestra la URL `pos.test` y el
   comando de PowerShell para resolverla hacia el ALB.
3. Al terminar, ejecuta `bash deploy/aws-dev.sh down`.

Los tags de ECR son inmutables. Si cambia el código o el `Dockerfile`, sube la versión en `package.json` antes de ejecutar `up`. La imagen de ejecución usa Alpine y las tareas de ECS invocan los scripts con `node` directamente. Los comandos con `npm` se ejecutan desde WSL.

El servicio de desarrollo configura `PG_POOL_MAX=3` por base operativa. El
pool de `control_plane` admite hasta cinco conexiones por proceso. El comando
`up` despliega exclusivamente el stack ECS sobre los stacks de red y base de
datos ya aprovisionados. Su tarea puede leer secretos bajo
`programa-cajas/dev/tenants/`.
Antes de desplegar este cambio, el secreto de aplicación `programa-cajas/dev/app` en Secrets Manager debe incluir `SMTP_ENCRYPTION_KEY`:
una clave de 32 bytes en 64 caracteres hexadecimales o base64, obligatoria para
guardar y enviar correo SMTP configurado en la base operativa.
El secreto antiguo `programa-cajas/dev/migrations/cafeteria` puede quedar
retenido de despliegues previos; la tarea general ya no lo utiliza.

El stack de base de datos de desarrollo declara **7 días de retención** para
`programa-cajas-dev-db` aun cuando se omita `RDS_BACKUP_RETENTION_DAYS`.
Desplegar una plantilla anterior que declare 1 día puede reducir la retención
efectiva y acortar la ventana restaurable. Antes de reconciliar el stack,
revisa el drift y una vista previa `REVERT_DRIFT`, incluida la posible
recreación de RDS y los cambios en la asociación del secreto.

`backup` usa una tarea puntual de ECS y respalda `cafeteria` si omites el slug.
Requiere RDS disponible, el bucket de dev y una imagen con el cliente PostgreSQL
y los scripts de respaldo y restauración. La tarea muestra el código de salida
y los resultados por tenant. El stack de S3 se administra por separado con
`backup-storage`. Consulta el [procedimiento de respaldo, retención y restauración](RESPALDOS_S3.md).

La imagen incluye los módulos de [respaldo según actividad](RESPALDOS_S3.md#copias-periódicas-según-la-actividad-del-negocio)
y comprueba la carga de los tres ejecutores de mantenimiento. El comando
`backup` de desarrollo sigue limitado a copias puntuales. Mantener apagado
el proceso continuo hasta autorizar su instalación, almacenamiento privado
persistente, presupuesto, recepción de avisos y capacidad de conexiones.
La instalación del indicador actual se limita a bases de laboratorio.

En AWS dev, el respaldo usa una conexión de mantenimiento de RDS inyectada
solo en esa tarea, después de confirmar que la URL de aplicación apunta a la
misma base. Esto permite respaldar tablas cuyo permiso de lectura falta en un
rol operativo; el servicio web no recibe esas credenciales.

### Imagen y permisos del ensayo de recuperación

Con la aplicación en `v3.13.3` se mantiene el restaurador publicado
`restore-3.13.3-1bf13a491f4e` mientras no se seleccione otra imagen.

**Preparación local de D08.** En WSL, desde el checkout revisado, ejecuta
`bash deploy/push-ecr.sh --prepare-restore` con la base local v3.13.3.
El número de la base identifica la imagen de mantenimiento. La web sigue
en v3.14.0 con su propia entrada. El preparador comprueba el identificador
de la base, copia el JavaScript versionado de `database/`, `lib/` y `server/`
y admite trece archivos explícitos de mantenimiento, incluidos los módulos
nuevos de actividad, supervisión y comprobantes. Revisa también los archivos
pendientes de incorporar a Git. El script contrasta los SHA-256 y carga los
módulos sin red antes de asignar `restore-3.13.3-r5`. Se detiene si esa
etiqueta local identifica otra imagen. Conserva `RESTORE_DIGEST` y la imagen
anterior de cada ensayo, incluidas r2 y r4. La imagen requiere un comando explícito y
prescinde de la sonda HTTP de la web.

El perfil de comprobantes para cuatro registros se añadió después de la
publicación de r5. Se ejecuta fuera del servicio de copias. Conservar el
digest de r5 en las tareas actuales. Para incluir el verificador actualizado
en otra imagen, preparar una revisión distinta y volver a probarla.

**Aceptación.** Ejecuta `node --test tests/unit/restore-infra.test.js` en
una copia aislada. En la imagen identificada por el digest, monta
`tests/` de esa revisión como `/app/tests` de lectura y un socket privado de
PostgreSQL 16.13 desechable. Para la prueba de conciliación, añade al mismo
contenedor de prueba el archivo independiente que no incluyen r4 ni r5, sin
reemplazar el directorio de scripts de la imagen.

```bash
--mount "type=bind,source=$PWD/scripts/conciliar-envio.js,target=/app/scripts/conciliar-envio.js,readonly"
```

Sin red, con `NODE_ENV=test`, `PG_SSL=false` y
`POSTGRES_TEST_URL` del servidor desechable, ejecuta
`node --test --test-concurrency=1 tests/integration/postgres-restore.test.js`.
Exige todos los casos, incluidas la vinculación del control y la revocación
de sesiones, y comprueba la limpieza. Para los casos D08 se fija
`PG_POOL_MAX=1`. Repite con `--cpus 0.5 --memory 1024m --memory-swap 1024m`
en el contenedor de mantenimiento. Registra los máximos observados de
memoria y conexiones. El ensayo con almacenamiento simulado y datos pequeños
deja pendientes la carga y la recuperación completa en destino.

Para ensayar el reemplazo del proceso, ejecutar
`RESTORE_DIGEST="$digest_ensayado" bash tests/continuidad/relevo-actividad.sh`
con las imágenes locales verificadas de r5 y PostgreSQL 16.13. Para repetir
la prueba anterior, indicar `RESTORE_REVISION=r4` y su propio digest. Primero se
comprueba que el vigilante rechace la falta del montaje. Después se usan
cinco contenedores sucesivos sin red con el mismo volumen anónimo privado
y bases de prueba. El tercero sale deliberadamente con código 86 antes del acuse.
Los dos reemplazos deben conservar la intención de envío y permitir la copia
del otro negocio. Al terminar se retiran las bases y los contenedores de la
prueba y su volumen. No conectar este ensayo al piloto.

**Revisión en destino.** Cada paso externo requiere el alcance autorizado.
Para v3.14.0 y v3.15.1 selecciona explícitamente la revisión. La comparación
verifica la entrada correspondiente a la web desplegada (`build-demo-entrada-3-14-0`
o `build-demo-entrada-3-15-1`), la demo separada
`build-demo-ecs-split-1` apagada, el prefijo de los negocios, el túnel,
la ausencia de ALB y la pareja seleccionada. La ruta histórica v3.13.3 conserva
r2. La propuesta anterior de r4 usaba el par con Tres Aromas. No usarla
para el piloto. Tomar el alias privado del
registro verificado en el entorno de mantenimiento y confirmar su referencia
de conexión. No inferir el alias del nombre comercial ni guardarlo en Git.
Con permiso de lectura, comparar con CloudFormation sin crear cambios.

```bash
export RESTORE_PAIR=piloto RESTORE_PILOT_SLUG="${piloto:?Falta el alias verificado}"
RECOVERY_IMAGE_TAG=restore-3.13.3-r5 bash deploy/aws-dev.sh recovery diff
```

Solo con presupuesto y autorización de cada paso, publica la imagen
ensayada por identificador y prepara el conjunto de cambios sin ejecutarlo.
Verifica antes que la etiqueta esté libre. Si ya existe con el mismo digest,
omite la publicación. Ante cualquier diferencia detente.

```bash
RESTORE_DIGEST="$digest_ensayado" bash deploy/push-ecr.sh restore-3.13.3-r5
RECOVERY_IMAGE_TAG=restore-3.13.3-r5 RESTORE_DIGEST="$digest_ensayado" bash deploy/aws-dev.sh recovery plan
```

Revisar el identificador exacto del conjunto. Además de las cuatro imágenes
de mantenimiento, r5 cambia la variable de pareja únicamente en RestoreTask
y sustituye en su política el prefijo de lectura de versiones de Tres Aromas
y la referencia de conexión por los del piloto. Comprobar ambos sentidos,
la exclusión del suspendido y el rechazo de un tercer destino. Detenerse ante
cualquier otro cambio de permisos, eliminaciones ajenas a la sustitución
de las definiciones, cambios de web, demo, secretos, RDS o red.
La ejecución requiere autorización aparte. Antes de ejecutar,
conserva la plantilla y el digest remoto anterior. Para revisar la reversión
usa `env -u RESTORE_PILOT_SLUG RESTORE_PAIR=actual RECOVERY_IMAGE_TAG=restore-3.13.3-r2 bash deploy/aws-dev.sh recovery diff`
con la misma web. Comprueba primero la compatibilidad de los cortes y el
esquema.

**Ohio, 30 de diciembre de 2026.** Se ejecutó el cambio de mantenimiento
a `restore-3.13.3-r5` a las 22:52 de La Paz. Quedaron activas las definiciones
de respaldo 19, recuperación de control 2, migración 19 y restauración 20.
Solo la última recibe el alias privado del piloto. La web conservó la
revisión 24 y la demo permaneció apagada. La prueba de arranque cargó los
cuatro módulos y validó argumentos sintéticos. En una ventana posterior
se restauraron versiones exactas de S3 en bases temporales de Ohio. Se
verificó el control por separado y cada negocio activo con lecturas del
otro antes y después de instalar las señales. Las temporales se retiraron.
Falta medir la conmutación y el primer cobro conciliado de ambas cajas.

Para v3.15.1, `candidate diff` y `up` consultan las cuatro definiciones de la
pila estable. Conservan r5 con el piloto o r2 con su configuración anterior.
Se detienen ante revisiones mezcladas, una pareja inválida o variables que
contradigan lo desplegado. Una actualización de la web requiere su propio
comprobante de fuentes e imágenes. Para cambiar el mantenimiento por
separado usar `recovery diff` y revisar su plan antes de ejecutarlo.

La sustitución de imágenes por sí sola deja las tareas puntuales. R4 separa
`BACKUP_STATE_DIR` del espacio de trabajo `BACKUP_DIR`. La candidata local
r3 usaba una sola ruta y queda fuera del plan de publicación.

En Ohio se activó la [vigilancia por negocio](RESPALDOS_S3.md#copias-periódicas-según-la-actividad-del-negocio)
en la pila independiente `ProgramaCajasD08Vigilancia`. La primera ronda
del 30/12 a las 23:21 de La Paz guardó tres versiones. Se verificó la señal
en las dos bases activas. La tercera conserva su estado suspendido y solo
participa en mantenimiento. Se restauraron ambas copias automáticas
activas en temporales con lectura cruzada. Los avisos técnicos de ambas
bases, la ronda de los 15 minutos y el arranque de la tarea de reemplazo
devolvieron `sin_cambios` sin duplicar versiones. Pasaron 79,264 segundos
entre el inicio de parada y la primera ronda completa del reemplazo.
Ese tiempo mide el relevo del vigilante, no la recuperación de una caja.
El canal privado recibió tres alarmas de ausencia durante el arranque
y la de fallo con un evento técnico identificado. Las cuatro volvieron
a `OK` sin forzar su estado.
Revisar capacidad, gasto y atención de la guardia por separado. No usar
el instalador del laboratorio en el piloto.

#### Vigilancia independiente de los negocios

Desde WSL se puede revisar la plantilla de una pila **separada** de las
tareas puntuales. El generador no requiere una sesión, no llama a AWS y
no despliega la plantilla. Para inspeccionar únicamente los tipos de
recursos sin mostrar referencias del proyecto, usar

```bash
bash deploy/aws-dev.sh vigilancia plantilla | node -e '
const { Resources } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
for (const [id, r] of Object.entries(Resources)) console.log(id, r.Type)'
```

La plantilla usa el manifiesto local ensayado de r5 y el comando
`--vigilar-actividad`. La única tarea se sustituye con parada previa y
120 segundos para terminar. Una sustitución puede dejar un intervalo sin
vigilancia. Medirlo y comprobar la primera ronda. El bloqueo en PostgreSQL
sigue siendo necesario. La tarea no recibe tráfico del panel. Antes de
activar, confirmar el mismo digest en el ECR privado de Ohio. Validar la
plantilla por sí solo no comprueba que exista la imagen en el registro.

La plantilla monta un [punto de acceso EFS](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-properties-ecs-taskdefinition-efsvolumeconfiguration.html)
con autorización IAM y cifrado en tránsito. El estado se guarda en
`/estado-d08`, el directorio privado de UID y GID 1000 y modo 700. Verificar
que coincida con el usuario de la imagen. Los datos de trabajo, incluidos
los archivos temporales de pg_dump, permanecen en `/app/backups` dentro del
contenedor. La política de conservación mantiene el sistema de archivos
ante sustitución o retirada de la pila. Inventariarlo antes de cualquier
reversión y no perder el acceso a las intenciones por conciliar.

El estado predeterminado es `apagado`. Crear la pila aun en ese estado
provisionaría recursos que pueden generar gasto. Revisar previamente la
capacidad de RDS, el coste de Fargate, IPv4, almacenamiento, red, registros,
métricas y alarmas. No confundir el saldo promocional con un límite de gasto.

Antes de solicitar un cambio, cotejar estos datos con el destino autorizado.

1. Usar el clúster de ProgramaCajasEcsDev, la VPC y el grupo de aplicación
   del piloto. Elegir dos subredes públicas de esa VPC en zonas diferentes.
   Comprobar resolución DNS, egreso, acceso a RDS y el acceso privado a EFS
   por TCP 2049 exclusivamente desde el grupo del vigilante.
2. Comparar las referencias de los secretos de aplicación y mantenimiento
   con las de la tarea de respaldo. No copiar sus valores. La ronda de
   mantenimiento del 30/12/2026 devolvió tres bases distintas además del
   control. El inventario de copias puede incluir bases sin acceso al POS.
   Contrastar el registro, la base y su OID, el estado y la referencia de
   cada negocio antes de completar los parámetros. Usar los ARN completos
   de las tres referencias en `SecretoCafeteria`, `SecretoTresAromas` y
   `SecretoAdicional`. Para `NegocioAdicional`, usar el alias verificado
   de la tercera base. No deducir la asociación de un nombre de archivo.
   Comprobar la señal por base, el versionado y la retención. Ante cambios
   de inventario o referencias, detener la activación y revisar la plantilla.
   No reactivar negocios para satisfacer el ensayo de dos cajas.
3. Elegir un tema SNS autorizado en Ohio y comprobar los destinatarios y
   permisos de CloudWatch por un canal independiente. La pila de vigilancia
   no crea suscripciones. Las alarmas solo existen en estado `activo`. Una
   detecta el evento `alerta_respaldo` y las otras tres vigilan por separado
   la ausencia de rondas durante 20 periodos de un minuto. Una respuesta
   `sin_cambios` cuenta como actividad del proceso, sin renovar el punto
   recuperable. Comprobar la primera evaluación, el retraso de los registros
   y la recepción efectiva antes de confiar en las alarmas.
4. En una ventana autorizada medir la sustitución de la tarea con el panel
   apagado. Verificar el estado privado antes y después, la omisión sin
   movimientos, los cierres por separado y la restauración aislada de ambos
   negocios. Verificar el plazo máximo desde el incidente hasta la vuelta
   al servicio. La validación local de plantilla no demuestra estos pasos.
5. Si falla una comprobación, mantener el panel cerrado y recuperar la
   cobertura mediante el mecanismo anterior autorizado. Para retirar el
   servicio, revisar el cambio a `apagado`, que también retira sus alarmas.
   Confirmar cero tareas pendientes y activas y conservar las referencias
   de EFS. No borrar objetos ni retirar avisos sin una alternativa verificada.

##### Canal privado de comprobación de alertas

Para revisar la plantilla del canal independiente desde WSL, sin crear
recursos ni mostrar los identificadores del proyecto, ejecutar

```bash
bash deploy/aws-dev.sh vigilancia avisos | node -e '
const { Resources } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
for (const [id, r] of Object.entries(Resources)) console.log(id, r.Type)'
```

Antes de crear, comprobar las pilas existentes. Con autorización de gasto
se usa `ProgramaCajasD08Notificaciones` en Ohio. Incluye un tema SNS con
una [clave KMS propia](https://docs.aws.amazon.com/sns/latest/dg/sns-key-management.html),
una suscripción a una única cola SQS cifrada con retención de 14 días y
las políticas de publicación y entrega. La clave tiene coste mensual y
las solicitudes pueden generar gasto. No se incluyen teléfonos ni correos.
La salida `Avisos` corresponde al parámetro del mismo nombre de la pila
`ProgramaCajasD08Vigilancia`. El permiso de publicación de CloudWatch
se restringe a sus alarmas en este proyecto y región.

1. Verificar el cifrado y la suscripción confirmada. Comparar su destino
   con el ARN de la cola de la salida `Cola`. Detener la prueba si hay otro
   destinatario. Para el ensayo autorizado, publicar un aviso sintético y
   cotejar tema, identificador y texto en la cola sin eliminar mensajes.
2. Verificar también una transición real de CloudWatch y su entrega.
   Distinguir el arranque, los ensayos identificados y los fallos operativos.
   Revisar el historial de acciones, el nombre de la alarma, la hora y el
   estado recibido. Confirmar que las cuatro alarmas vuelven a `OK`.
3. La cola acredita recepción técnica. La guardia debe acreditar por
   separado recepción y respuesta por su canal autorizado. Mantener la
   vigilancia y el canal durante la reversión hasta comprobar el relevo.

**Orden de transición.** Antes de sustituir las tareas existentes, con el
tráfico detenido y las asociaciones verificadas, respalda y ensaya cada
negocio con la herramienta compatible con el control anterior. Tras instalar
el mantenimiento, realiza el [ensayo independiente de control](RESPALDOS_S3.md#recuperación-independiente-de-control_plane).
El registro anterior carece de los vínculos que necesita el servidor nuevo.
Solo después de verificar las copias y con autorización de esquema, aplica
`node database/migraciones-control.js` sin opciones de plataforma en el
ejecutor de mantenimiento con conexión de control. Comprueba los vínculos
por nombre y OID antes de usar las nuevas tareas de negocios. Verifica copias
recuperables antes y después de v30 por alias. Para reabrir se requiere la
aplicación compatible y un nuevo ingreso. Ante una discrepancia conserva
los originales y el tráfico detenido. Revertir la plantilla requiere revisar
la compatibilidad de las copias y del esquema ya aplicado.

El contexto CDK `restorePair` se configura con `RESTORE_PAIR=actual` por
defecto para reproducir la configuración anterior de `cafeteria` y
`tresaromas`. Este último está suspendido y queda fuera de la prueba activa.
En r5 son obligatorios `RESTORE_PAIR=piloto` y `RESTORE_PILOT_SLUG` tanto
al preparar el plan como al invocar `backup-restore`. El alias coincide
con `NegocioAdicional` en la plantilla de vigilancia. La sonda exige dos
bases v30 activas con estaciones propias. Si falta alguna, detener el ensayo
antes de crear una base temporal y completar el alta ordinaria de la estación.
Para un entorno histórico, `RESTORE_PAIR=historica` selecciona la pareja de
`cafeteria` y `verificacion-rds` con sus referencias anteriores. Sustituye
`RESTORE_PROBE_SECRET_NAME` por esta selección cerrada. El cambio de pareja
requiere revisar la política y desplegarla con autorización. Pasar `--probe`
solo elige la sonda de una ejecución, sin conceder permisos. Consulta el
[ensayo aislado](RESPALDOS_S3.md#ensayo-aislado-de-restauración) antes de usar
`backup-restore`. Evita `up` para actualizar solo el restaurador, ya que
también reconcilia la aplicación.

### Auditoría de respaldos

La auditoría de operaciones sobre los respaldos se prepara en el stack separado
`ProgramaCajasBackupAuditDev`. `backup-audit synth` sintetiza solo ese stack;
`backup-audit diff` compara contra AWS sin crear un change set. Consulta el
[alcance, costo y procedimiento de verificación](RESPALDOS_S3.md#auditoría-de-objetos).

### Servicio web y migraciones

Si ECS está pausado con cero tareas, `up` arranca RDS y reanuda el servicio.
El ALB conserva su costo mientras siga provisionado. Con el túnel validado,
usa `AWS_DEV_ALB_MODE=disabled bash deploy/aws-dev.sh up --version 3.9.2`
para retirar el ALB y su target group del stack ECS, previa autorización.
El modo predeterminado (`auto`) conserva la configuración de un stack
existente y usa solo el túnel al crear un stack nuevo con el secreto de
Cloudflare disponible. Usa `AWS_DEV_ALB_MODE=enabled` para volver a
aprovisionar el ALB si se necesita acceso directo de desarrollo.

Si el rol del secreto del tenant tiene permisos de datos, ejecuta el
bootstrap en un ejecutor con `TENANT_MIGRATION_DATABASE_URL` inyectada desde
Secrets Manager. La URL debe apuntar a la misma base que el secreto del tenant
y usar el rol que posee los objetos. El comando `npm run bootstrap:tenant -- <slug>`
aplica las migraciones con ese rol y valida también la conexión de aplicación.

`migrate --all` primero respalda en S3 las bases de negocios activos,
suspendidos o con versión previa. El respaldo y la migración usan el mismo
[criterio de selección](RESPALDOS_S3.md#ejecutar-y-comprobar-los-respaldos).
Se omiten los negocios archivados cuya base ya no existe en el clúster.
Si falla un respaldo o el inventario está vacío, no migra ninguna base.
Después, una tarea ECS recorre el mismo registro, exige un respaldo confirmado
en esta ejecución y aplica las migraciones pendientes a cada base. Comprueba
el historial de esquema y los permisos de la aplicación antes de actualizar
`control_tenants.schema_version`. Conserva el estado activo, suspendido o
archivado de cada negocio. Si falla una base, detiene el recorrido y permite
reintentar sin repetir migraciones ya registradas. `migrate <slug>` también
respalda todas las bases antes de modificar solo el negocio indicado.
Las credenciales maestras de RDS se inyectan solo en esta tarea puntual; el
servicio web no las recibe. `up` despliega el código, pero la migración se
inicia explícitamente con `migrate --all`. Las correcciones contables v10
pertenecen a la base común y se aplican a cualquier negocio, sin excepción
para `cafeteria`. Consulta la [guía de v10](CONTABILIDAD_B_V10.md) para
comprobaciones y recuperación.

Consulta el [registro de verificación de RDS y ECS](EVIDENCIA_RDS_ECS_DEV.md)
para ver las pruebas por tenant y los datos de reversión.

El respaldo automático de `migrate` corresponde al esquema **previo**.
Para ensayar la nueva versión tras una migración, confirma el historial y
genera otro respaldo autorizado. Registra los [datos del corte](RESPALDOS_S3.md#ensayo-aislado-de-restauración)
de ambos archivos por separado.

## Costos aproximados

- En Ohio cada tarea activa cuesta unos USD 0,01734 por hora con IPv4 pública. La demo suma unos USD 0,52 por 30 horas o USD 12,66 por 730 horas, más la zona privada de USD 0,50 al mes y el uso de Cloud Map. Apagar la demo libera su IPv4 y cómputo, pero conserva la zona y las imágenes. Se excluyen tráfico, registros, impuestos y créditos. [Tarifa regional de ECS](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonECS/current/us-east-2/index.json) · [IPv4](https://aws.amazon.com/vpc/pricing/) · [Route 53](https://aws.amazon.com/route53/pricing/) · [Cloud Map](https://aws.amazon.com/cloud-map/pricing/)
- ALB y Fargate cuestan del orden de **$2 USD al día** encendidos. El total varía con el uso. [Precios de Elastic Load Balancing](https://aws.amazon.com/elasticloadbalancing/pricing/) · [Precios de Fargate](https://aws.amazon.com/fargate/pricing/)
- RDS detenida deja de cobrar por la instancia y conserva cargos de almacenamiento y copias de seguridad. Se enciende automáticamente después de **7 días**. [Instancias RDS detenidas](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_StopInstance.html)

## Dominio y túnel

Cloudflare sirve HTTPS para los subdominios de `admicash.com`. `cloudflared` se conecta a
Cloudflare desde ECS y envía las peticiones a Nginx por loopback. Los
[egresos de la tarea](RED_AWS_VPC_SUBREDES_SG.md#egreso-de-la-tarea-ecs)
incluyen TCP/UDP `7844` para el túnel.

### Crear el túnel y el secreto

1. En Cloudflare, abre **Networking → Tunnels → Create Tunnel**, crea un
   túnel administrado remotamente y elige Docker para localizar el token de
   instalación. El comando que muestra la consola contiene la credencial.
   [Crear un túnel](https://developers.cloudflare.com/tunnel/get-started/)
2. En Secrets Manager, en `us-east-2`, crea un secreto de tipo **Other type
   of secret** con la vista **Plaintext** y la clave administrada
   `aws/secretsmanager`. Guárdalo como `programa-cajas/dev/cloudflared-token`.
   El valor debe ser únicamente el token como texto plano, sin JSON,
   comillas ni saltos de línea. Transfiere el valor entre las consolas y
   mantenlo fuera de la terminal, el repositorio y los logs.
3. En un despliegue futuro autorizado, `up` consulta `DescribeSecret` y
   pasa a CDK el ARN completo del secreto si existe. Si Secrets Manager
   devuelve `ResourceNotFoundException`, usa la definición con solo
   `App`. Los demás errores de consulta interrumpen `up`.

### Publicar los subdominios

1. Activa la zona en Cloudflare y comprueba que el certificado del borde
   cubre `*.admicash.com`.
2. En el túnel, agrega una ruta **Published application** con hostname
   `*.admicash.com` y servicio `http://localhost:3000`. Deja vacío **HTTP Host
   Header** para que Next.js reciba el `Host` original y resuelva el tenant.
   [Rutas publicadas](https://developers.cloudflare.com/tunnel/concepts/routing/) · [Parámetros de origen](https://developers.cloudflare.com/tunnel/reference/origin-parameters/)
3. En DNS, comprueba o crea el CNAME comodín `*.admicash.com` hacia
   `<UUID-del-túnel>.cfargotunnel.com` en modo **Proxied**.
   [Registros DNS comodín](https://developers.cloudflare.com/dns/manage-dns-records/reference/wildcard-dns-records/)
4. Al encontrar el secreto del túnel, `up` configura `TENANT_HOST_SUFFIX` con
   `admicash.com` y `ALLOWED_ORIGINS` con `admicash.com,*.admicash.com`. Si se
   configura `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, conserva el mismo valor en
   todas las instancias.

### Rotar o revocar el token

- Para una rotación programada, selecciona **Rotate token** en el túnel,
  actualiza el secreto existente con el nuevo valor y fuerza una nueva
  implementación del servicio ECS desde su consola. Las tareas nuevas
  reciben `AWSCURRENT` al iniciar. Comprueba que el conector nuevo se
  registre y que las tareas anteriores terminen.
  [Rotación en Cloudflare](https://developers.cloudflare.com/tunnel/reference/tunnel-tokens/) · [Inyección de secretos en ECS](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/secrets-envvar-secrets-manager.html)
- Si el token se compromete, rota de inmediato y fuerza la desconexión de
  los conectores existentes mediante la operación **Clean up Cloudflare
  Tunnel connections**. La rotación invalida el token anterior para
  conexiones nuevas. La desconexión revoca las sesiones activas, con
  posible interrupción hasta que las tareas ECS arranquen con el secreto
  actualizado. [Desconexión de conectores](https://developers.cloudflare.com/api/resources/zero_trust/subresources/tunnels/subresources/cloudflared/subresources/connections/methods/delete/)

### Validar antes de retirar el ALB

- [ ] En ECS, comprueba `App` en estado `HEALTHY`. Su chequeo ejecuta
  `GET http://127.0.0.1:3000/api/health` desde el contenedor. Desde fuera de AWS,
  ejecuta `curl -fsS -w '\nHTTP %{http_code}\n' https://cafeteria.admicash.com/api/health`
  y verifica HTTP 200 y `{"status":"ok"}`.
- [ ] Inicia sesión por HTTPS en `cafeteria.admicash.com` y en un segundo
  tenant activo, por ejemplo `panaderia.admicash.com`. Comprueba que cada
  sesión acceda a los datos de su tenant y que la cookie lleve `Secure`.
  Cloudflare comunica el HTTPS del navegador mediante `X-Forwarded-Proto`,
  que lee `server/lib/sesion.js`.
  [Cabeceras HTTP de Cloudflare](https://developers.cloudflare.com/fundamentals/reference/http-headers/)
- [ ] En una ventana de pruebas, reemplaza la tarea desde el servicio ECS
  y mide el tiempo hasta que el conector de la tarea nueva aparezca activo
  en Cloudflare y se recupere `/api/health` por HTTPS.
- [ ] Correlaciona los estados de `App` y `Cloudflared` en ECS, el estado del
  conector en Cloudflare y los streams `app/App/<task-id>` y
  `cloudflared/Cloudflared/<task-id>` en CloudWatch. Si `App` está saludable
  pero el conector está desconectado o Cloudflare devuelve 1033, revisa
  arranque, token, egreso y DNS. Si el conector está activo y Cloudflare
  devuelve 502 por fallo de origen, revisa el HTTP local y la URL de la ruta.
  [Diagnóstico de Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/troubleshooting/)
- [ ] Registra costos de Fargate, ALB, IPv4 pública, logs, transferencia y
  Cloudflare según el plan. Compara latencia p50/p95 con la ruta ALB desde
  los mismos clientes. Mide memoria y CPU de la tarea y de los contenedores
  bajo carga, usando Container Insights si está habilitado. Revisa margen
  frente a 1024 MiB y eventos de reinicio o falta de memoria.
- [ ] Comprueba `bootstrap` con la revisión de tarea que incluye el conector.
  Comprueba también el código de salida de `backup --all`, que usa su propia
  definición de tarea.
- [ ] Retira el ALB en un cambio posterior únicamente tras validar el túnel
  y confirmar que el ALB carece de tráfico de clientes durante el periodo
  de observación. Revisa `RequestCount` del ALB y sus consumidores antes
  de preparar el cambio.
- [ ] Antes de configurar `CLIENT_IP_HEADER=cf-connecting-ip`, confirma que
  el ALB ya fue retirado o que su Security Group bloquea todo tráfico de
  clientes. Valida por el túnel que el login y las consultas públicas de
  caja reciben la IP esperada de Cloudflare.

### IP del cliente en el login y las consultas públicas de caja

Con `TRUST_PROXY=true`, `CLIENT_IP_HEADER` define la única cabecera que se
lee para obtener la IP del cliente.

| Valor | IP utilizada |
| --- | --- |
| `x-forwarded-for` (predeterminado si la variable está ausente) | Última entrada de `X-Forwarded-For`, que añade el ALB. |
| `cf-connecting-ip` | Dirección de `CF-Connecting-IP` enviada por Cloudflare. |
| `x-real-ip` | Dirección de `X-Real-IP` escrita por el proxy de confianza. |

Si falta la cabecera seleccionada o su valor no contiene una IP válida en
la posición esperada, se usa `default`. Un valor de `CLIENT_IP_HEADER`
desconocido también usa `default` y genera un aviso una sola vez. El límite
de login por cuenta sigue activo.

Mantén `x-forwarded-for` como valor predeterminado mientras el ALB acepte
tráfico de clientes, incluso durante las pruebas del túnel. Si ambas rutas
están activas, una petición directa al ALB puede falsear `CF-Connecting-IP`.
Configura `CLIENT_IP_HEADER=cf-connecting-ip` solo tras retirar el ALB o
bloquear todo tráfico de clientes en su Security Group.
[Cabeceras HTTP de Cloudflare](https://developers.cloudflare.com/fundamentals/reference/http-headers/)
