# Etapa C · Recuperación de dos cajas sin el servidor original

Este ensayo opcional comprueba qué ocurre si se pierde la respuesta de un cobro y luego se detienen PostgreSQL y la web. Genera dos comercios de prueba en un entorno aislado. No cambia los servidores, los datos ni las cuentas de desarrollo.

## Ejecución local

Desde la raíz de la copia de trabajo en Linux o WSL, con autorización explícita para el ensayo y la limpieza de sus bases sintéticas, ejecutar

```bash
bash tests/continuidad/ejecutar.sh --confirmar-laboratorio
```

Para medir la recuperación sin una réplica permanente, ejecutar por separado

```bash
bash tests/continuidad/ejecutar.sh --confirmar-laboratorio --desde-copia
```

En este modo, cada uno de los tres cortes se guarda con `pg_basebackup` y se verifica con `pg_verifybackup`. Se arranca una copia de trabajo en un socket privado para cotejarla y se retira el servidor de prueba antes de seguir. En el momento del incidente no hay servidor de reserva ni directorio de datos preparado en el destino. Se requiere espacio temporal para los tres respaldos y las restauraciones de trabajo hasta que termine el aislamiento.

Se necesita un usuario sin privilegios de administrador, espacios de nombres de usuario y red habilitados, Bash, Git, tar, iproute2, util-linux, Bubblewrap y `pg_config` apuntando a la instalación completa de PostgreSQL en `/usr/lib/postgresql/<versión>/bin`. Deben estar disponibles Node del proyecto, las dependencias locales y Chromium de Playwright en `~/.cache/ms-playwright`. La ejecución de referencia usó Node 22.23.5 y PostgreSQL 18.7. El entorno desplegado puede usar otra versión.

El lanzador transmite una selección de los archivos de trabajo a un sistema de archivos temporal en memoria. Monta las dependencias y navegadores en modo de lectura. Arranca con variables propias, sin rutas externas ni servidor de bases expuesto por TCP. Los procesos internos no deben ejecutarse por separado. Si no puede crear el aislamiento, detenerse y revisar los requisitos. No sustituirlo por una conexión a otro servidor.

Se generan un control de prueba, dos bases v30, cuentas efímeras, dos perfiles de Chromium y una copia física local verificada. Las migraciones inicializan bases vacías. El [fixture de PostgreSQL](../postgres-fixture.js) retira las bases creadas en la ejecución, con terminación forzada de conexiones solo si impiden la limpieza. Al terminar se detienen los servidores y se desecha el entorno temporal junto con los datos, las sesiones y la copia. No hay que retirar directorios del equipo.

## Criterios de aceptación

1. En el modo predeterminado el primario espera a que la réplica aplique las escrituras. En ambos modos el ensayo comprueba la posición reproducida y compara tres estados en puntos sin escrituras concurrentes. El primer estado contiene las cajas abiertas. El segundo incluye las ventas. El tercero añade la desactivación de un administrador y la invalidación de las sesiones de un negocio.
2. Dos cajeros con el mismo identificador local abren turnos con 100 Bs. Se comprueba cada sesión en su propio comercio y en el otro. La respuesta pública a una sesión ajena debe carecer de usuario autenticado, turno, movimientos y productos privados.
3. B vende por 25 Bs. A registra un pedido de 26 Bs, pero el navegador descarta la respuesta. El borrador de A queda en revisión. En A se desactiva un administrador y se cambia la generación de acceso. La sesión anterior de A deja de funcionar y la de B sigue vigente.
4. Se detienen la web y el primario. Con el origen inaccesible, el ensayo rechaza siete referencias de control defectuosas. En `--desde-copia` también se restaura el segundo corte y se exige `copia_sin_baja_rechazada`. Aunque sus pagos coinciden, los accesos quedaron desactualizados. Se retira ese servidor y se restaura de nuevo desde el tercer corte. Solo después de verificar posición y contenido se cambia el socket. El control y ambas bases se recuperan juntos.
5. Con la web reiniciada se exige ingreso nuevo en A, continuidad en B y rechazo cruzado en ambos sentidos. A conserva el mismo borrador y recupera el movimiento original sin reenviar el cobro. Una venta posterior de 25 Bs en cada negocio deja dos pagos en A por 51 Bs y dos en B por 50 Bs. Se comprueban los turnos y las existencias.
6. Exigir salida 0, una prueba aprobada, marcador `verificado`, cero bases sintéticas restantes, cero clientes adicionales y parada de ambos servidores. Conservar solo los hitos y tiempos agregados. Si falta uno, investigar antes de aceptar la ejecución.

## Diario y barrera del ensayo D08

El [observador del ensayo](../../scripts/lib/admision-ensayo.js) se ejecuta
en un proceso hijo sin las variables de las cajas. Antes de la primera venta
requiere un contraste completo de los dos negocios y del control. Guarda un
intento antes de cada pulsación de cobro y espera la confirmación por negocio,
huella de la clave e importe en centavos. En la venta que pierde la respuesta,
el intento sigue pendiente hasta verificar el movimiento original.

Una baja pausa las ventas antes de cambiar los accesos. El destino y el origen
deben coincidir con la baja prevista y las confirmaciones acumuladas. El
incidente suspende otra vez los cobros. Se comprueba el inventario del destino
tras el cambio de socket antes de hacer ventas nuevas. El cambio conserva la edad
del corte. La prueba verifica 14 asientos, incluidos cuatro intentos y cuatro
confirmaciones, la baja y las tres comparaciones. El plazo de respuesta del
observador es de dos segundos. Con el objetivo de 30 minutos se avisa a los
25 y se detiene a los 29. La ventana de ensayo caduca por separado a los
30 minutos desde el inicio. El perfil histórico de cinco minutos conserva
el aviso a los 240 s y la parada a los 290 s. En ambos perfiles, el diario
mide por separado los 15 minutos desde el incidente hasta la confirmación
del primer cobro nuevo de cada negocio. Promover la réplica o registrar dos
cobros en una sola caja no completa la recuperación.

Los archivos se crean una sola vez con modo 600 en una carpeta privada 700,
se sincronizan y enlazan por hash. El proceso conserva la última huella y
rechaza un historial incompleto. La carpeta vive en memoria fuera de ambas
bases y del proceso web. Se descarta al acabar la prueba. En destino se
necesita almacenamiento durable en otro dominio de fallo con la última huella
en custodia independiente. La barrera se limita al generador sintético.

## Cómo interpretar los tiempos

- `edadUltimoContrasteMs` mide desde el inicio del último cotejo hasta el incidente. Es una muestra local. La prueba no mide la antigüedad continua durante la jornada.
- `ms` mide desde antes de detener la web hasta cada hito. El resultado final incluye el reingreso, dos nuevos cobros y sus verificaciones. El modo predeterminado prepara la réplica antes del incidente. Con `--desde-copia`, el tiempo incluye dos restauraciones en memoria, su verificación y el descarte del corte con permisos obsoletos. La prueba tiene un tiempo máximo propio de cuatro minutos y falla antes si se agota una espera.
- `copia_restaurada_y_verificada` mide la recuperación física local. La máquina, el software y los respaldos ya están disponibles. Faltan medir en destino el aprovisionamiento, la recuperación a un instante, las comunicaciones y la conmutación de los servicios reales.
- La copia, la réplica y las referencias de contraste viven en la misma máquina. Se pierde el proceso primario, pero se conservan el equipo, los perfiles y las referencias. El registro es un recurso del ensayo. No es un diario de operaciones instalado en la aplicación.
- Ambos modos dejan un solo servidor operativo. No se simulan la pérdida de la máquina completa, corrupción propagada, otra caída durante la recuperación, restablecimiento de la redundancia, proveedores de pago ni interrupciones de la demo desplegada. La recuperación conjunta tampoco sustituye las copias históricas por negocio.

## Antes de aceptar el destino

Usar la [guía de recuperación](../../docs/RESPALDOS_S3.md) y las [reglas para ventas pendientes](../../docs/VENTAS_OFFLINE.md). Exigir un punto recuperable de antigüedad máxima de 1 800 s durante toda la operación y la recuperación integral en hasta 900 s. Probar la pérdida del origen con una referencia de pagos y revocaciones que sobreviva al incidente. Detener la reapertura si persisten diferencias o si el origen todavía admite escrituras. Conservar perfiles y claves de operación sin repetir cobros.

Para comprobar el efecto de la demo harán falta dos perfiles de prueba autorizados, uno por negocio, y permiso específico para el ciclo de la demo. Registrar por alias el turno, las colas, los borradores, las ventas, los pagos y las existencias antes, durante y después. Comprobar que las sesiones se mantienen en el negocio correcto, que el vecino permanece operativo y que no aparecen escrituras ni reenvíos inesperados. No registrar contraseñas, cookies ni datos personales. Este lanzador no toca la demo.
