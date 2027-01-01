# Seguridad del repositorio

Las fuentes de los controles de integración son [Security scans](../.github/workflows/security.yml), [Security services](../.github/workflows/security-services.yml), [Dependabot](../.github/dependabot.yml) y el [hook local](../.githooks/pre-commit). Los [resultados fechados de los escáneres](ESCANEOS_SEGURIDAD.md) corresponden a sus respectivas revisiones.

| Herramienta o control | Configuración | Cuándo corre | Comando o acción exacta |
| --- | --- | --- | --- |
| Exclusiones de secretos y respaldos | `.gitignore` | Al preparar archivos con Git | `git check-ignore -v .env.local backups/ ejemplo.sql ejemplo.dump .aws/` |
| Exclusiones del contexto Docker | `.dockerignore` | Al construir una imagen | `docker build .` |
| Plantillas de entorno con placeholders | `.env.example`, `.env.production.example` | Referencia manual | Revisión de archivos; no hay comando configurado |
| Gitleaks | `.github/workflows/security.yml`, `.githooks/pre-commit` | Push y pull request: commits nuevos; lunes y manual: historial completo; hook activo en el clon verificado | `docker run --rm -v "$PWD:/repo:ro" ghcr.io/gitleaks/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f git --redact --log-opts="$REVISION_RANGE" /repo`; para historial completo, `docker run --rm -v "$PWD:/repo:ro" ghcr.io/gitleaks/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f git --redact /repo` |
| Hook pre-commit | `.githooks/pre-commit` | Antes de cada commit con `core.hooksPath=.githooks`; si Docker no está disponible, avisa y permite continuar | `docker run --rm --network none -v "$PWD:/repo:ro" -w /repo ghcr.io/gitleaks/gitleaks:v8.30.1 git --pre-commit --staged --redact --no-banner` |
| Betterleaks | `.github/workflows/security.yml` | Push y pull request: commits nuevos; lunes y manual: historial completo | `docker run --rm -v "$PWD:/repo:ro" ghcr.io/betterleaks/betterleaks:v2.0.0-rc.16@sha256:f75270a15a9c65bdc85c2e78c74409bee8f10d030b6e9045c09d59a3b92321f8 git /repo --revision="$REVISION_RANGE" --redact`; para historial completo, `docker run --rm -v "$PWD:/repo:ro" ghcr.io/betterleaks/betterleaks:v2.0.0-rc.16@sha256:f75270a15a9c65bdc85c2e78c74409bee8f10d030b6e9045c09d59a3b92321f8 git /repo --redact` |
| Semgrep | `.github/workflows/security.yml` | Push, pull request, lunes y manual | `docker run --rm -v "$PWD:/src:ro" -w /src semgrep/semgrep:1.189.0@sha256:2408c330d17e5454690bb878ecbe48161ca20dca131c763128f0dc4b01e27d40 semgrep scan --config p/security-audit --error .` |
| CodeQL | `.github/workflows/security.yml` | Push, pull request, lunes y manual; requiere Code scanning habilitado | `github/codeql-action/init@819595899d1cfe1cc8699600736abce75d59edb3` y `github/codeql-action/analyze@819595899d1cfe1cc8699600736abce75d59edb3`, JavaScript/TypeScript, `security-extended` |
| OWASP Dependency-Check | `.github/workflows/security.yml`, `security/dependency-check-suppressions.xml` | Push, pull request, lunes y manual | `npm ci --ignore-scripts` y `docker run --rm -v "$PWD:/src:ro" -v "$PWD/dependency-check-report:/report" owasp/dependency-check-action@sha256:dda68c99698090afe2e97247e7040b043ad82b3f5b467d74e4a64c1f310cde0b --project programa-cajas --scan /src/package-lock.json --scan /src/node_modules --suppression /src/security/dependency-check-suppressions.xml --format HTML --out /report --failOnCVSS 7 --nvdDatafeed 'https://dependency-check.github.io/DependencyCheck_Builder/nvd_cache/nvdcve-{0}.json.gz'` |
| Grype | Job `Grype container image` de `.github/workflows/security.yml` | Push, pull request, lunes y manual | `grype docker-archive:runner.tar --fail-on high --vex "$GITHUB_WORKSPACE/security/runner.openvex.json" --show-suppressed` |
| SonarQube Cloud | `.github/workflows/security-services.yml` | Push, pull request, lunes y manual, solo con variables y token configurados | `SonarSource/sonarqube-scan-action@v8.3.0` |
| Snyk | `.github/workflows/security-services.yml` | Push, pull request, lunes y manual, solo con token configurado | `npm install --global snyk`; `snyk test --file=package.json --severity-threshold=high` |
| npm audit | Sin hook ni workflow propio | Manual | `npm audit --omit=dev --json` |
| Dependabot | `.github/dependabot.yml` | Semanal: npm de raíz, GitHub Actions y Docker | Configuración automática de GitHub; sin comando local |

El 14 de diciembre de 2026 se verificó que este clon tiene `core.hooksPath=.githooks` en su configuración local y que `.githooks/pre-commit` es ejecutable. La activación se configura por clon con `git config core.hooksPath .githooks` y se puede comprobar con `git config --local --get core.hooksPath`. Si Docker no está disponible, el hook avisa que el escaneo fue omitido y deja continuar el commit.

En la revisión del 13 de diciembre, `.git/hooks/` contenía solo ejemplos. No existían `.pre-commit-config.yaml`, `.husky/`, `lefthook.yml`, `.gitleaks.toml`, `.gitleaksignore` ni `.npmrc`. No había binarios locales de Gitleaks o Betterleaks en el PATH de WSL; por ello no se ejecutó un escaneo local del árbol ni del historial en esa revisión. No se encontró una allowlist de Gitleaks; `security/dependency-check-suppressions.xml` limita su excepción a `exceljs@4.4.0` y diez CVE identificados, con vencimiento. El [registro de escaneos](ESCANEOS_SEGURIDAD.md) recoge las ejecuciones. `grep -rnE "addImage|WorkbookReader|WorkbookWriter" server app scripts components lib` no encontró usos de esas rutas.

`npm audit --omit=dev --json` encontró 5 vulnerabilidades moderadas, 0 altas y 0 críticas; no mostró paquetes high/critical. El inventario por nombre sensible de `git ls-files` devolvió `.env.example`, `.env.production.example` y `cdk.context.json`; las coincidencias de `backup` corresponden a archivos de código/configuración con ese término en el nombre, no a respaldos de datos. `cdk.context.json` se conserva versionado (CDK recomienda hacerlo); sus claves de nivel superior son `availability-zones:account=919800783621:region=us-east-2` y `availability-zones:account=195920580707:region=us-east-2`. Ninguna coincide con `secret|password|token|credential`; no se encontraron claves con nombres de credenciales.

## Brechas frente a los controles solicitados

- Escaneo de secretos en el hook pre-commit. Requiere activar el hook en cada clon y tener Docker disponible para escanear el contenido en staging.
- Check en CI: existen escaneo de secretos, análisis estático y auditoría de dependencias; los servicios opcionales dependen de credenciales y CodeQL de la configuración de GitHub.
- Auditoría de dependencias: OWASP está en CI; `npm audit` figura solo como comando manual documentado.
- Dependabot: configurado en `.github/dependabot.yml` para npm, GitHub Actions y Docker con frecuencia semanal.
- Exclusión de dumps: `.gitignore` cubre `backups/`, `*.bak`, `*.backup`, `*.dump` y `*.sql`.
- Archivo de contexto CDK versionado: se conserva versionado (CDK recomienda hacerlo); no se encontraron claves con nombres de credenciales.
- SonarQube Cloud y Snyk requieren configuración disponible para la ejecución. Si falta, el resumen de GitHub Actions indica **omitido** para el servicio correspondiente y su job de escaneo aparece omitido.
- Revisión estática: Semgrep y CodeQL están configurados; SonarQube Cloud es opcional.

## Artefactos del build y escaneo de imagen

El `Dockerfile` fija por digest las imágenes de Node.js y Alpine. Mantén la misma rama de Alpine en ambas para que los módulos nativos usen la misma libc. Las etapas `builder` y `production-deps` usan `npm ci` con el mismo `package-lock.json`. La segunda omite las dependencias de desarrollo. El `runner` recibe el binario de Node y las dependencias de producción sin incluir los gestores de paquetes de Node.

APK instala los paquetes firmados de la rama de Alpine seleccionada, incluido el cliente PostgreSQL 16. Las revisiones pueden variar al reconstruir sin caché. BuildKit verifica el SHA-256 del paquete de certificados de RDS con `ADD --checksum`. La compilación comprueba que el usuario de ejecución pueda cargar Sharp y ejecutar `pg_dump` y `pg_restore`.

Betterleaks aplica las [excepciones por huella](../.betterleaksignore) a cada valor en todo el repositorio. Tres corresponden al literal ficticio de la prueba de custodia, un texto de ayuda de la pantalla de activación y la contraseña de PostgreSQL de un entorno de pruebas desechable. Nunca reutilices esos valores en servicios reales.

La cuarta huella identifica el [commit público `80ccde7`](https://github.com/aws/agent-toolkit-for-aws/commit/80ccde7c69517ded213d18deddee7ab2d7afc23d) de `aws/agent-toolkit-for-aws`. La regla `generic-api-key` lo marcó por la palabra `access` en el nombre de la herramienta de la línea anterior en [skills-lock.json](../skills-lock.json#L35-L36). Betterleaks sigue analizando el archivo y cualquier nuevo identificador de commit.

**Grype container image** construye `runner` para `linux/amd64` y exporta la imagen por su ID local a `runner.tar` en el directorio temporal del job. Grype actualiza su base, registra su fecha y analiza ese archivo. **El job falla por hallazgos de severidad alta o crítica, incluso sin parche**, y también ante errores del escáner. Dependency-Check aplica su propio umbral CVSS 7 y actualiza los datos NVD desde el [feed del proyecto](https://github.com/dependency-check/DependencyCheck_Builder).

El [documento OpenVEX](../security/runner.openvex.json) solo corresponde a esta imagen `runner` para Linux amd64. No lo apliques a otras imágenes con las mismas versiones de APK. El job comprueba primero las evidencias en la imagen identificada por su ID y muestra los hallazgos que clasifica OpenVEX. Si falla la comprobación, se detiene el job.

- Para [CVE-2026-157324](https://www.cve.org/CVERecord?id=CVE-2026-157324), los tres paquetes de BusyBox 1.37.0-r35 corresponden a una compilación sin el servidor HTTP afectado. El job comprueba la lista de aplicaciones del binario.
- Para [CVE-2026-120664](https://openssl-library.org/news/secadv/20261222.txt), las versiones APK conservan el identificador 3.5.10-r0. La imagen sustituye las dos bibliotecas por las compiladas con el [parche oficial](https://github.com/openssl/openssl/commit/7b8b76968ed09e0d9b9e4a920f269c4b639953f9). BuildKit comprueba la descarga y el job coteja ambas bibliotecas con las sumas de la etapa de compilación. Retira la recompilación y la declaración correspondiente al actualizar los paquetes a una revisión corregida.

Dependabot revisa semanalmente npm, las acciones fijadas por SHA y la base Docker. Quality y Dependency-Check leen la versión de Node.js del `Dockerfile`. Al actualizar imágenes de servicios y comandos de CI, revisa sus digests manualmente. Si rota el paquete de certificados, verifica la nueva descarga antes de reemplazar el SHA-256.

Desde la raíz del repositorio, consulta el log de **Grype container image** para el último commit local. GitHub Actions solo incluye los cambios que ya llegaron a GitHub.

```bash
(
  set -e
  run_id=$(gh run list --workflow security.yml --commit "$(git rev-parse HEAD)" --limit 1 \
    --json databaseId --jq '.[0].databaseId // empty')
  if [[ -z "$run_id" ]]; then
    echo "Este commit aún no tiene una ejecución de Security scans."
    exit 1
  fi
  job_id=$(gh run view "$run_id" --json jobs \
    --jq '.jobs[] | select(.name == "Grype container image") | .databaseId')
  if [[ -n "$job_id" ]]; then
    gh run view --job "$job_id" --log
  else
    echo "Grype no figura en la ejecución $run_id."
  fi
)
```

Comprueba el digest de la base, el hash del lockfile, las versiones instaladas, el ID de la imagen, la versión de Grype y sus hallazgos. El [código de salida 2](https://oss.anchore.com/docs/guides/vulnerability/filter-results/#set-failure-thresholds) indica que se alcanzó el umbral.

## Controles de aplicación y despliegue

El `Dockerfile` ejecuta la imagen final con `USER node`; `.dockerignore` excluye `.env*`, `.git` y `backups`. `infra/lib/ecs-stack.js` entrega credenciales mediante `secrets` tanto a la aplicación como a la tarea de migración; sus bloques `environment` contienen configuración operativa sin valores sensibles.

`SMTP_ENCRYPTION_KEY` es obligatoria para cifrar y descifrar las contraseñas SMTP. En AWS se guarda en Secrets Manager. Las tareas de reemplazo necesitan la clave con la que se cifraron las contraseñas. Si se pierde, las contraseñas almacenadas quedan ilegibles y deben ingresarse de nuevo. Las variables de respaldo `SMTP_USER` y `SMTP_PASS`, si se usan, también se inyectan como secretos. Al migrar datos de un negocio, comprueba el cifrado de las contraseñas existentes.

[`server/lib/sesion.js`](../server/lib/sesion.js) verifica la firma `HS256` y la expiración (`exp`) del JWT de la cookie `pos_session` con `HttpOnly`. La firma acredita la integridad y el origen del token. Su contenido sigue siendo legible. Los controles de acceso consultan al usuario activo y su rol vigente. Las contraseñas se verifican por separado con bcrypt (10 rondas). Cajeros usan un PIN numérico de al menos cuatro dígitos. Los perfiles administrativos y técnicos usan contraseñas de al menos ocho caracteres con letra y número.

Al emitir una sesión de `developer`, `propietario` o `admin`, el servidor añade un `sid` al JWT y registra la sesión en `sesiones_admin` de la base operativa. Para aceptar el token deben coincidir tenant, `sid` y usuario, la fila debe tener `expira_en` futura y `revocada_en` nula. La función de servidor `revocarSesionesAdministrativas` marca las sesiones de un usuario o de todo el tenant. El cierre de sesión en `/api/auth` limpia la cookie. Otro proceso puede verificar la sesión con el mismo `SESSION_SECRET` y acceso a las mismas bases. La vigencia es de 15 minutos para `developer`, 30 para `propietario` y `admin`, y 8 horas para `user`, cuyo acceso también exige un dispositivo POS activo.

Para cajeros, el servidor comprueba el usuario activo, el dispositivo POS
activo y la revisión de sesión de ese operador en el negocio. La baja
interrumpe el acceso. La reactivación de laboratorio registra un comprobante
inmutable de cupos en la misma transacción y cambia la revisión. La sesión
anterior y las credenciales emitidas sin revisión requieren un ingreso nuevo.
La [integración de cupos](../tests/integration/postgres-cupos.test.js#L231)
comprueba el rechazo entre procesos y el aislamiento entre negocios.

Antes de actualizar, verifica el historial hasta v30, incluidos los comprobantes
de cupos introducidos en v28, y completa el reemplazo de todos los emisores y
validadores antes de reanudar la operación. Para recuperar el turno abierto,
usa **Salir** e ingresa de nuevo en la misma terminal vinculada, como se
comprueba en [M51](calidad/PRUEBAS_MANUALES.md#m51). La reactivación real
queda sujeta a las [verificaciones de destino](calidad/PRUEBAS_MANUALES.md#matriz-de-preparación-para-publicar).

En producción, la cookie de sesión usa `Secure` cuando la conexión se identifica como HTTPS. El servidor considera `x-forwarded-proto` y, cuando falta, la URL de la petición. Las cookies de los perfiles administrativos y técnicos son de sesión, sin `Max-Age`. El detector de inactividad de la interfaz solicita el cierre de sesión tras 15 minutos.

En producción, `instrumentation.js` comprueba la configuración de arranque mediante `server/lib/secretos.js`. Exige `SESSION_SECRET` de al menos 32 caracteres y valida `DEVELOPER_PASSWORD` si la variable heredada está presente.

### Credencial técnica del negocio

El [aprovisionador](../database/provisionar-tenant.js) genera una credencial de
`developer` por negocio cuando falta la [variable heredada](DEUDA_TECNICA.md#variable-developer_password-heredada).
El comando local informa la versión aplicada y **no imprime la contraseña**.
La demo usa las [cuentas de prueba](COLABORACION.md#5-primer-acceso-como-propietario-y-cajero).

Cuando el proceso de mantenimiento aporta `custodiarDeveloper`, el aprovisionador
entrega la clave generada a esa función dentro de la transacción. Una repetición
ordinaria conserva la contraseña existente. La rotación de una clave generada
requiere un canal de custodia. Consulta la [prueba de aprovisionamiento](../tests/integration/postgres-provisioning.test.js#L156).

### Sesiones tras una recuperación

Cada sesión del POS lleva una huella firmada de la base, la relación de usuarios
y la generación de acceso del negocio. El servidor comprueba el registro activo
incluso si el proceso ya tiene una conexión abierta. La incorporación previa al
alta tiene alcance separado y comprueba la identidad física de su base y usuarios.
Las cookies anteriores a esta versión requieren nuevo ingreso una vez. Las
recuperaciones autorizadas posteriores cambian solo la generación del negocio
afectado. La pantalla de caja ignora cookies inválidas y permite volver a entrar.

Antes de activar esta versión, sigue el [procedimiento de recuperación](RESPALDOS_S3.md#autorización-de-una-base-recuperada).
Una restauración de datos sobre las mismas tablas o un retroceso físico de
todo el clúster puede conservar las identidades. Mantén esos destinos aislados.

### Límites de inicio de sesión

`server/repositories/auth.repo.js` guarda los fallos de credenciales en `login_intentos` de la base operativa del negocio.

| Contador | Fallos en una ventana de 15 minutos | Bloqueo al alcanzar el umbral |
| --- | --- | --- |
| Cuenta, por tenant y nombre de usuario normalizado | 20 | 15 minutos |
| IP, compartido por las cuentas de esa base operativa cuando el límite por IP está habilitado | 5 | 15 minutos |

La ventana se mide desde el primer fallo. Mientras el bloqueo esté vigente, los siguientes intentos reciben `429`, incluso con la clave correcta. Al vencer el bloqueo o una ventana sin bloqueo, la siguiente comprobación elimina el contador vencido. La validación exitosa de credenciales limpia el contador de la cuenta y el de la IP si se usó.

El repositorio habilita el contador por IP cuando `TRUST_PROXY`, tras quitar espacios de los extremos y convertir a minúsculas, vale `true`. La extracción de IP en `server/lib/ip-cliente.js` exige el valor literal `TRUST_PROXY=true`. `CLIENT_IP_HEADER` admite `x-forwarded-for` (por defecto, con la última IP de la lista), `cf-connecting-ip` y `x-real-ip`. El proxy debe controlar el valor que usa la aplicación. Si la extracción devuelve `default`, los intentos se agrupan bajo `ip:default` cuando el contador IP está habilitado. Esto incluye cabeceras ausentes, inválidas o no admitidas. Si el contador IP está deshabilitado, se aplica solo el límite por cuenta.

### Límites de emparejamiento POS

El canje de códigos de emparejamiento usa claves `emparejar:*` propias en `login_intentos`. El límite es de 20 fallos por tenant y 5 por IP válida, con 15 minutos de ventana y 15 minutos de bloqueo. Cuando la extracción de IP devuelve `default`, se aplica solo el contador del tenant. Un canje exitoso limpia el contador de su IP cuando existe. El contador del tenant vence según su ventana o bloqueo.

## Identidad del dueño de AdmiCash

El panel empieza apagado. La base de control admite un único titular incluso
pendiente o bloqueado. Las cuentas de negocios, incluido `developer`, y soporte
carecen de acceso. El ensayo de identidad es independiente de las pantallas.

### Entrada privada de ensayo

La [sonda](../deploy/panel/entrada.cjs) permite comprobar D02 y parte de D03
sin conectar el panel a la aplicación. El [ensayo local](../tests/entrada-panel/entrada.test.cjs)
usa un puerto efímero en `127.0.0.1`, nombres de prueba y claves generadas en
memoria. La [imagen independiente](AWS-DEV.md#sonda-de-acceso-al-panel) usa
`127.0.0.1:3100` y el nombre exacto del panel. Sin configuración privada válida
su proceso termina antes de escuchar. El despliegue de la web no inicia la sonda.

- El frontal de ensayo termina HTTPS y conserva el nombre del panel. La entrada
  solo admite `GET` y `HEAD` en `/verificar-entrada`. Devuelve 204 sin cuerpo ni
  cookie al titular verificado, 403 ante una identidad o cabecera inválida y 404
  para los demás métodos y rutas. Las respuestas no se almacenan en caché.
- El operador fija el equipo, la audiencia única y la dirección individual.
  La sonda verifica
  la firma RS256 del [token de aplicación de Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/),
  emisor, audiencia, vigencia y usuario. Ignora las cookies para identificar al
  titular. Nunca sigue direcciones recibidas en la credencial.
- La imagen obtiene las claves públicas por HTTPS del equipo configurado en
  `/cdn-cgi/access/certs`. Limita cada espera a tres segundos y la vigencia local
  de las claves a cinco minutos. Ante un identificador de clave desconocido
  permite una nueva consulta tras 30 segundos desde la última carga válida.
  Una renovación necesaria que falle o redirija se deniega. El
  [ensayo de rotación](../tests/entrada-panel/sonda.test.cjs) simula esas respuestas
  sin usar el servicio externo. La caché de claves no comprueba la revocación de
  una sesión. Mantener la validación de Access en el borde y en el conector.
- La configuración compartida mantiene el 404 del panel. El [frontal de laboratorio](../tests/entrada-panel/nginx.cjs)
  simula la ruta exacta por delante del comodín. Comprueba que las peticiones a
  los dos negocios conservan su nombre antes, durante y después de retirar esa
  ruta. No abre turnos, procesa ventas ni crea sesiones de AdmiCash.

En una copia aislada con Node.js 22, dependencias locales, OpenSSL y Nginx con
TLS y `auth_request` en el `PATH`, ejecutar desde la raíz sin salida a Internet, archivos de
entorno, credenciales ni servicios reales.

```bash
node --test --test-concurrency=1 tests/entrada-panel/*.test.cjs deploy/demo/entrada-d.test.cjs tests/unit/host-plataforma.test.js
```

**Antes de usar una ruta real** se requiere una ventana autorizada. Verificar el
nombre exacto antes del comodín y la [validación de la audiencia en el conector](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/origin-parameters/#access)
solo para el panel. No usar las claves de ensayo en destino. Comprobar la
renovación y la revocación en destino. La sonda no sustituye la contraseña ni el
segundo factor de AdmiCash. Ante un cruce de identidades, una respuesta del
POS al nombre central o una caja redirigida a Access, detener el ensayo y
restaurar la denegación 404 de la entrada compartida conservando Access.
Comprobar las dos cajas antes de cerrar la ventana.

### Aplicación detrás de la entrada de ensayo

La [plantilla D03](../deploy/panel/origen.conf) sirve exclusivamente para
`panel.admicash.test` en un laboratorio. El [frontal de ensayo](../tests/entrada-panel/origen.cjs)
sustituye `X-Forwarded-Proto` por el protocolo del visitante y abre otra
conexión HTTPS con verificación del certificado y del nombre del servidor.
La entrada privada comprueba el nombre solicitado, el nombre indicado en
TLS y un único valor `https` antes de consultar la sonda. Solo el conector
de confianza debe poder alcanzar esa entrada. Si se la expone directamente,
un cliente podría declarar por su cuenta el protocolo de la primera conexión.

La consulta a la sonda usa una ubicación interna. La sonda recibe la
credencial de Access y el origen, sin el cuerpo ni la cookie de AdmiCash.
La aplicación recibe el origen original, el nombre de destino, HTTPS, el
puerto público 443 y una marca privada recién generada. Nginx descarta las
cabeceras del cliente y compone únicamente las previstas para el panel.

- Solo pueden pasar las cookies de intento, reto y sesión del panel. Una
  cookie duplicada se rechaza antes de consultar la aplicación.
- Un fallo del verificador corta el reenvío. Mantener la respuesta privada y
  sin caché también ante una denegación. No registrar cuerpos, credenciales,
  cookies ni la configuración resultante.
- El acceso del borde deja intactos los requisitos de contraseña, segundo
  factor y CSRF. Comprobar que una acción con origen hermano o CSRF inválido
  no altera una sesión legítima. Cerrar después con una acción válida y
  verificar que la cookie anterior ya no da acceso.

La [comprobación local](AWS-DEV.md#comprobar-el-origen-del-panel-en-laboratorio)
usa datos sintéticos. La plantilla no se instala en la entrada de los comercios.

### Identidad persistente y recuperación independiente

El MFA ya ensayado con el directorio vacío conserva su evidencia para la
identidad temporal. La [tarea persistente](AWS-DEV.md#tarea-privada-por-apertura-en-ohio)
requiere comprobar por separado al titular definitivo, los dos negocios, el
registro archivado, las claves y el historial del control. Mantener separados
el paquete desechable, la inscripción inicial y las aperturas ordinarias.
El arranque ordinario rechaza un titular pendiente, bloqueado o sin reservas.

**Alta definitiva pendiente de autorización**

1. Con la ruta cerrada y sin tareas del panel, contrastar el destino del
   control restaurable y los tres UUID del directorio por un canal independiente.
   Verificar por separado la identidad del titular y preparar la recuperación
   de la cuenta de Access, del segundo factor y de la administración del
   proyecto. Evitar depender para ello del mismo teléfono o de una sesión
   del panel. Comprobar el canal de aviso y la clave pública de emergencia.
2. Seguir la [preparación privada](#preparación-privada). El gestor entrega por
   tubería protegida la solicitud a `node scripts/inicializar-plataforma.js`
   con un rol de mantenimiento exclusivo. Confirmar el UUID asignado y el
   origen exacto. Usar una sesión de inscripción privada, aislada y autorizada
   para el mismo control, con Access individual y MFA. Falta validar ese canal
   en destino. Si no está disponible, mantener cerrado. No habilitar una
   excepción de arranque para cuentas pendientes ni usar la tarea temporal.
3. Confirmar el TOTP dentro del plazo de cinco minutos y guardar las ocho
   reservas por separado. Comprobar el ingreso con un código nuevo, cerrar
   la sesión y verificar que no queden retos vigentes. Fijar el inventario
   aprobado con los cuatro UUID y la huella de las dos claves independientes.
   Preservar la referencia fuera de la copia del control y custodiar las
   claves estables por separado del inventario, la contraseña y las reservas.

**En cada apertura** exigir el titular exacto y MFA en Access sin excepciones
por ruta, validación del JWT en origen, contraseña y TOTP de AdmiCash. No usar
la cookie del borde como sesión central. La comprobación del JWT por sí sola
no acredita la política MFA del proveedor. Verificar en destino el rechazo
anónimo, de otro usuario y de una sesión anterior. La definición usa referencias
y ECS inyecta los valores privados al arrancar cada contenedor. Mantener fuera
de la web el inventario, el token del túnel, el material de custodia y la
credencial de mantenimiento. Renovar la marca de proxy por tarea y conservar
las claves del factor y de sesión. La hora de corte se fija por apertura.

**Ensayo independiente de pérdida total.** En un control aislado con
identidad sintética, cortar el acceso y comprobar el cierre de todas las
tareas antes de simular la pérdida del autenticador y las ocho reservas.
Seguir la [custodia de emergencia](#custodia-de-emergencia-del-titular)
en el mismo UUID. Verificar bloqueo, solicitud, firma en el equipo separado
y confirmación de un solo uso. Exigir la revocación de sesiones, retos y
reservas previos, el rechazo del factor anterior, ocho reservas nuevas,
aviso recibido por otro canal y un ingreso nuevo con el factor de reemplazo.
Contrastar permisos, ambos negocios y estado comercial antes y después.
Si faltan la contraseña o la clave de emergencia, mantener el bloqueo.
Este ensayo y la recuperación del acceso al proveedor requieren evidencias
propias. Evitar imprimir o conservar códigos, QR, cookies, firmas o claves.

### Identidad temporal del ensayo

El [paquete de prueba](AWS-DEV.md#paquete-temporal-de-identidad) escucha en
loopback. Nginx atiende HTTPS en 8443 y solo reenvía las rutas previstas
tras consultar el verificador local. El destino de Next es 3001 y el del
verificador, 3100. No publicar esos puertos. La web usa un rol propio y
PostgreSQL solo acepta conexiones por el socket privado del ensayo.

Reservar este paquete para una tarea aislada, sin rol de aplicación ni
acceso a las bases de los comercios. La configuración privada del proceso
se entrega exclusivamente por `PANEL_ENSAYO`. Contiene el certificado
temporal y su clave, una contraseña y una invitación aleatorias diferentes
para un titular ficticio y la configuración de Access con vencimiento.
No incluir estos datos en plantillas, argumentos, imágenes ni registros.
La ventana máxima es de 30 minutos. La invitación inicial vence antes,
por lo que se debe coordinar con el titular el momento del arranque.

Antes de una prueba remota comprobar que el único conector esperado exige
Access, valida el certificado del origen y conserva el nombre del panel.
Mantener las claves del conector fuera de la aplicación. Denegar el acceso
al vencer, retirar la ruta exacta y comprobar el 404 tras Access, las dos
cajas y la retirada de los recursos exclusivos. La pérdida total del factor
y las reservas requiere la comprobación independiente de custodia.

#### Verificar la imagen de identidad en local

Con autorización para el ensayo, ejecutar desde la raíz en WSL
`bash tests/entrada-panel/controles.sh`. El [lanzador](../tests/entrada-panel/controles.sh)
requiere OpenSSL, Docker, la verificación de identidad por STS en Ohio y la
imagen local cuya huella fija [publicacion.sh](../deploy/panel/publicacion.sh).
Ante una diferencia se detiene. No descarga imágenes ni publica puertos.

El [caso D03](../tests/entrada-panel/controles.cjs) usa solo la interfaz local
del contenedor, con un certificado efímero, Access simulado y un titular
ficticio. Comprueba protocolo, origen, sustitución de cabeceras, cookies y
caché. El cierre desde otro origen o con un CSRF incorrecto debe conservar
la sesión. Después del cierre válido, tanto un cliente sin cookie como otro
que conserve la anterior deben volver al ingreso. Exigir un caso aprobado
sin omisiones. La ruta y la configuración efectivas del proveedor se
comprueban por separado en destino.

### Rol del panel y lectura del directorio recuperado

La [consulta del panel](../server/repositories/plataforma.repo.js) verifica
que cada fila de `control_tenants` pertenece a la tabla vigente. Hace la
comprobación en la misma consulta que el listado o la ficha, incluso si un
filtro, un cursor o un ID ocultarían el problema. Una sola referencia antigua
produce un 503 sin fichas ni totales. Un directorio vacío válido responde
200 y una ficha inexistente, 404. Mantén el panel cerrado y revisa la
[conciliación del registro](RESPALDOS_S3.md#conciliación-del-registro-restaurado-en-el-mismo-clúster)
antes de cambiar conexiones. Una vez iniciadas sesiones o creados eventos
en la copia ya no se puede suponer que la huella inicial siga siendo válida.

El [auxiliar del rol](../scripts/rol-panel.js) cubre identidad, directorio
y escritura del registro interno. El primer comando imprime SQL para
revisión local, sin conectarse. El segundo comprueba permisos efectivos
mediante una transacción de lectura. Cada comprobación en un destino externo
necesita autorización propia.

```bash
node scripts/rol-panel.js --plan
node scripts/rol-panel.js --comprobar
```

1. Revisa el plan para un rol nuevo llamado `admicash_panel_web`. Confirma
   base, propietario y permisos de conexión antes de autorizar un cambio.
   El plan no crea credenciales, no sustituye un rol existente y no retira
   permisos de otros clientes. No conectes su salida directamente a psql.
2. Usa un proceso independiente con `PANEL_HABILITADO=false`, `PG_SSL=true`
   y `CONTROL_DATABASE_URL` exclusiva del rol web en `control_plane`, con
   servidor explícito y sin parámetros en la URL. Usa el canal privado
   habitual y la CA de confianza del destino. Conserva la conexión del POS.
3. Comprueba la salida de `--comprobar` y el código de retorno. Debe indicar
   `rolVerificado=true` y siete tablas. La revisión rechaza membresías,
   permisos de creación, tablas temporales, conexión a otras bases de usuario
   y permisos de tabla o columna fuera del contrato. Incluso si todas las
   columnas actuales son legibles, conceder SELECT a la tabla completa
   también expondría columnas futuras y se rechaza. Revisa especialmente
   los permisos heredados de PUBLIC. Su retirada en una base compartida
   puede interrumpir las cajas. Inventaría antes todos los clientes y
   autoriza por separado cualquier ajuste, con reversión comprobada.
4. El rol lee las columnas necesarias para el directorio, incluida la del
   último error para clasificarlo. Al navegador solo llega su categoría.
   No concedas lectura del nombre de base ni de referencias de secretos.
   En `plataforma_eventos` solo puede insertar las columnas del evento.
   El titular carece de acceso al historial, incluso por consulta directa.
   La web tampoco puede cambiar la lista de permisos de la identidad.
   La única tabla con permiso de borrado es la de límites de intentos.
   La revisión SQL no certifica por sí sola las políticas de red, IAM,
   funciones privilegiadas, gestión de credenciales ni acceso de soporte.

La [prueba de integración](../tests/integration/postgres-panel-persistente.test.js)
requiere PostgreSQL desechable con socket privado. Los casos con roles
requieren además el entorno en memoria de 21.07 con autenticación peer.
Usan dos negocios ficticios v30 y un archivado. Los cambios de PUBLIC se
limitan a las bases del fixture. No reproduzcas esa preparación en el piloto.

### Vigencia manual en control de ensayo

La [extensión](../database/migraciones-control.js) es opcional sobre identidad
v1. La suscripción v3 pierde la fecha al cancelar y aplica cortes automáticos.
El piloto conserva una fila por negocio en `plataforma_vigencia_manual` y usa
el registro inmutable de seguridad para reservar el identificador de cada
cambio aceptado. La revisión y el evento se confirman en la misma transacción.
El registro incluye actor, destino, operación, resultado, motivo y correlación.
Se excluyen formularios, secretos y datos de ventas.

- Solo con autorización de ensayo, preparar identidad v1 en un control
  desechable vacío y llamar a `migrarVigenciaManual()` antes de crear el
  titular y los roles. Requiere `NODE_ENV=test`, socket privado y el control
  temporal `pos_f3_…` sin TCP o el clúster efímero de ventanas en `/lab/db`.
  La migración ordinaria, el arranque y el plan SQL predeterminado dejan
  fuera esta extensión. Mantener Ohio sin cambios.
- Para este ensayo usar `planRol({ vigenciaManual: true })` y el
  [plan del POS](../deploy/panel/rol-pos.cjs) con la misma opción en el
  clúster de ventanas. Verificar ocho tablas para el panel. El rol del
  panel consulta el directorio por columna y puede consultar, insertar y
  actualizar únicamente los campos comerciales previstos. El rol del POS
  conserva su resolución de negocio y solo lee `tenant_id` y `suspendida`
  de la extensión. Ninguno puede actualizar `control_tenants`.
- Mantenimiento fija los permisos del titular. La ventana comprueba
  `sesion`, `cerrar` y `negocios.leer`, admite `cerrar_todas` y
  `cambiar_password` y exige además `vigencia.leer` y `vigencia.gestionar`
  en el ensayo manual. Un permiso adicional, incluido `auditoria.leer`,
  impide el arranque. Una identidad o un rol anterior requiere revisión
  independiente antes de abrir. El arranque nunca corrige concesiones.
- Las [acciones](../server/actions/vigencia-manual.actions.js) comprueban
  host, origen, sesión central, CSRF y `negocios.leer` en cada POST.
  `consultarVigenciaManualAction` exige `vigencia.leer` y recibe `tenantId`
  y `csrf`. `cambiarVigenciaManualAction` exige también `vigencia.gestionar`
  y añade `revisionEsperada`, `operacionId` (UUID) y `tipo`. Admite
  `renovar`, `suspender`, `reactivar` y `fijar_fecha`. Solo la última
  acepta y requiere `venceEl` con formato AAAA-MM-DD. Un conflicto devuelve
  409. Si falla la comprobación de control, detener las aperturas nuevas.
- En el POS del ensayo, la sesión local determina el negocio. La apertura
  comparte un bloqueo de PostgreSQL por negocio hasta terminar en caja.
  Los cambios comerciales toman ese bloqueo en exclusiva. Las dos bases
  confirman por separado. Ante una respuesta incierta, comprobar el turno
  existente antes de repetir una apertura.
- Para revertir en la base descartable, detener los procesos del ensayo,
  conservar la evidencia y, con autorización de borrado, ejecutar
  `migrarVigenciaManual({ revertir: true })`. Retira la tabla de vigencia
  con sus decisiones y el índice de claves. Conserva directorio, eventos
  e identidad. Los roles, permisos y sesiones de ensayo se retiran con
  el clúster temporal. La reversión queda fuera del CLI general.

Con autorización y el entorno aislado correspondiente, usar
`node --test tests/unit/vigencia-manual.test.js` para el calendario,
`NODE_ENV=test node --test tests/integration/postgres-vigencia-manual.test.js`
con `POSTGRES_TEST_URL` por socket para los conflictos y la reversión, y
`node --test tests/entrada-panel/persistente.test.cjs` dentro del laboratorio
de ventanas para la identidad, los permisos SQL y la persistencia. El caso de
PostgreSQL crea y retira su propia base temporal. Una omisión no acredita el caso.

Completar la verificación con dos cajas de ensayo. Abrir A con la fecha
vencida y dejar un pendiente recuperable. Suspender A y cerrar el panel.
Confirmar la denegación en otra estación de A y la apertura en B. Recuperar
el pendiente en la terminal y apertura originales y cerrar A tras conciliar.
Volver a ingresar al panel y renovar A dos veces con la misma petición.
Comprobar un solo mes añadido y la denegación de apertura hasta reactivar.
Verificar que una sesión local sin permiso sigue sin poder abrir.

### Preparación privada

1. Verificar destino, autorización de mantenimiento, ausencia de colisión con el
   slug `panel`, respaldo de control y restauración ensayada. En un control vacío
   preparar primero el registro habitual con `npm run migrate:control`. Sobre ese
   registro, `npm run migrate:control -- --plataforma` aplica la evolución central.
   Conciliar la versión 1 en `plataforma_migraciones` y el mismo inventario de
   negocios, estados y versiones operativas. Ante fallo comprobar la reversión
   antes de reintentar. Para retirar el servicio apagar el panel y preservar el
   esquema y los eventos.
2. Separar al propietario del esquema, al ejecutor del alta y al rol web. Reservar
   DDL al primero y la inserción del titular a mantenimiento. La web necesita
   lectura de control e identidad, actualización de contraseña, factor, paso
   y estado, operación de retos, sesiones, reservas y límites
   e inserción de eventos. Denegarle borrado de identidades, edición del historial
   y propiedad de objetos. Verificar los privilegios en destino antes de abrir
   tráfico. La migración no crea roles ni otorga accesos.
3. Inyectar `PANEL_SESSION_KEY` y `PANEL_TOTP_KEY_V1`, cada una de 32 bytes
   aleatorios independientes en hexadecimal minúsculo. Separarlas del POS, del
   ingreso, de las acciones y de SMTP. Compartirlas solo entre instancias del
   mismo entorno. La semilla usa AES-256-GCM v1 ligado al UUID. Custodiar las
   claves aparte del respaldo. Antes de rotar, preparar lectura de ambas versiones,
   recifrar y comprobar en una copia antes de retirar la anterior. El lector actual
   solo acepta v1. Cambiar la clave de sesión, el origen o NODE_ENV invalida las
   sesiones y también los verificadores de retos y reservas. Planificar primero
   la reposición privada.
4. Verificar al titular fuera de banda. Su gestor privado debe alimentar
   `node scripts/inicializar-plataforma.js` por una tubería protegida con un único
   objeto JSON. Incluir `base` (nombre de control verificado), `origen` (igual a
   `PANEL_ORIGEN`), `usuario` (3–64 letras ASCII minúsculas, números, puntos o
   guiones bajos o medios), `password` (exclusiva, al menos 15 caracteres sin
   contar espacios extremos, máximo 72 bytes UTF-8, bcrypt de coste 12) e
   `invitacion` (32 bytes aleatorios nuevos en hexadecimal minúsculo). Entregar
   la invitación al titular en privado. Evitar argumentos, archivos, historial,
   registros y capturas. El CLI solo comunica el estado. Si vence el alta inicial,
   `node scripts/inicializar-plataforma.js --renovar-pendiente` exige la misma
   cuenta pendiente, su contraseña y otra invitación. No reactiva cuentas.
5. Toda acción requiere el host del panel y Origin exacto. En HTTPS exigir ingreso
   verificado y sustitución de cabeceras externas. Mantener respuestas privadas
   fuera de cachés y trazas. `prepararIngresoPlataforma` entrega una prueba CSRF y
   fija la cookie de intento. En cada paso enviar la última prueba como `csrf`.
   Para el alta enviar usuario, contraseña e invitación a `inscribirPlataforma`.
   Al inscribir o reemplazar el autenticador, abrir Google Authenticator en el
   teléfono, pulsar **+** y escanear el QR del panel. Si se usa el mismo equipo
   o falla el QR, elegir **Usar la clave manual** y agregar una clave basada
   en tiempo. Confirmar el código de seis cifras en cinco minutos sin cerrar
   la página. Guardar las ocho reservas mostradas una sola vez fuera del teléfono.

El [formulario](../app/plataforma/_components/Acceso.js) dibuja el QR en
memoria en el navegador según el [formato de Google Authenticator](https://github.com/google/google-authenticator/wiki/Key-Uri-Format).
La etiqueta es **AdmiCash:Titular**. El QR y la clave manual contienen
el mismo secreto. No fotografiarlos, imprimirlos ni enviarlos a otros servicios.
Ambos se retiran de la pantalla al confirmar. En el ingreso ordinario solo se
pide el código del autenticador después de la contraseña. El flujo privado de
custodia de emergencia sigue separado de este formulario.

### Acceso y pérdida del dispositivo

- Tras preparar el ingreso, enviar usuario y contraseña a `iniciarSesionPlataforma`.
  Solo `verificarFactorPlataforma` concede sesión. Se acepta un TOTP de seis
  cifras del intervalo actual de 30 s y se descartan los intervalos ya usados.
  Sincronizar los relojes. Tras confirmar la inscripción esperar al siguiente
  intervalo para ingresar. Referencias en [otplib](https://github.com/yeojz/otplib)
  y [RFC 6238](https://www.rfc-editor.org/rfc/rfc6238).
- Los retos vencen a los 5 minutos. Cinco fallos en 15 minutos bloquean 15 minutos
  la fase por titular y, cuando se dispone de ella, por IP confiable. Alta e ingreso
  comparten el límite de contraseña. El éxito limpia los contadores aplicables.
- La cookie opaca `__Host-admicash_panel` usa Secure, HttpOnly, SameSite Strict,
  ruta raíz y ningún Domain. El HTTP local autorizado usa `prueba_admicash_panel`.
  Véase la [guía de sesiones de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).
  El servidor comprueba estado, permiso, revocación, 15 minutos de inactividad y
  máximo absoluto de 30 minutos. Cerrar todas o cambiar la contraseña requiere
  MFA de hace menos de 5 minutos. Volver a ingresar si venció ese plazo. Ambas
  operaciones revocan sesiones y retos. El cierre individual revoca solo la sesión
  presentada. Si falla control, verificar el cierre al recuperar servicio.
- Desde un dispositivo limpio, preparar e iniciar el ingreso con la contraseña.
  En el segundo paso usar una reserva en `recuperarPlataforma`. Esto invalida el
  factor perdido, todas las sesiones, retos y reservas anteriores. Inscribir la
  semilla nueva, confirmar el TOTP, custodiar las nuevas reservas e iniciar desde
  cero. El código consumido y el resto del lote anterior deben fallar.
- **Pérdida total o reinscripción interrumpida.** Suspender el acceso al panel y
  abrir un incidente privado. Con autorización específica, mantenimiento debe
  pasar al mismo UUID a estado `bloqueada` en control, verificar el evento
  `bloquear` y la revocación de sesiones, retos y reservas. Correlacionar con el
  registro externo del custodio. Conservar evidencia sin secretos. Verificar al
  titular por canales independientes establecidos previamente. Mantener el
  bloqueo hasta autorizar y verificar el [procedimiento privado de custodia](#custodia-de-emergencia-del-titular)
  para ese UUID. Quedan excluidos soporte, cuentas de negocio,
  restablecimiento web, otra alta y restauración de sesiones antiguas.
- **Ensayo sintético.** Con autorización y el [clúster temporal por socket](PRUEBAS.md#pruebas-de-sesión-en-wsl),
  ejecutar `npm run test:unit` y `npm run test:postgres`. La [prueba de identidad](../tests/integration/postgres-identidad-plataforma.test.js)
  simula las cabeceras y cookies de Next, compite por una reserva, comprueba las
  sesiones anteriores, intenta repetir el canje y prueba el bloqueo de custodia.
  Verificar aparte el ingreso HTTPS y la entrega privada antes de activar el panel.

### Custodia de emergencia del titular

El titular guarda personalmente la clave de emergencia fuera del teléfono y del
equipo de uso habitual. Este procedimiento cubre la pérdida del autenticador
y todas las reservas, o el corte durante la reinscripción. Requiere conservar
la contraseña vigente y la clave privada previamente registrada por su parte
pública. Si falta alguna, mantener el bloqueo. Una reserva ordinaria disponible
se utiliza por el flujo normal.

**Alcance actual.** Herramienta de mantenimiento para ensayo local. Antes de
usarla en destino, aprobar el incidente, comprobar el respaldo y la restauración
del control y acordar canales independientes de identificación y aviso. Cerrar
la ruta del panel en todas las réplicas y preservar los comercios. El valor
local de `PANEL_HABILITADO=false` es una condición de la herramienta. No
comprueba la configuración de otras réplicas.

**Preparación previa a cualquier incidente**

- En el equipo de custodia, usar un gestor privado para el par Ed25519 de
  emergencia. Mantener la clave privada separada de contraseñas, reservas,
  copias del control y servidor. Conservar una referencia verificada del titular,
  base y origen HTTPS. Acordar cómo detectar la sustitución de la clave pública.
- En el entorno protegido de mantenimiento fijar de antemano
  `PANEL_CUSTODIA_PUBLICA` (SPKI DER en Base64) y `PANEL_ROL_CUSTODIA` (rol
  efectivo `admicash_panel_custodia`). Restringir la edición de esa configuración.
  Cambiarla durante una recuperación anularía la garantía de custodia previa.
  La aplicación web debe carecer del privilegio de insertar identidades.
- Usar el entorno central configurado con `NODE_ENV=production`, el modo
  multiusuario por negocio `TENANCY_MODE=AWS_MULTI_TENANT`, `TENANT_HOST_SUFFIX`,
  `PANEL_ORIGEN`, `CONTROL_DATABASE_URL` y las claves de plataforma vigentes.
  Confirmar el destino y el cifrado del enlace. Se requiere el rol previsto,
  sin superusuario, sin alta privada y con las concesiones específicas
  para bloqueo, retos, reservas y registro de eventos. La excepción de laboratorio
  exige el control temporal exacto creado a partir de `POSTGRES_TEST_URL`.

**Permisos y recuperación del acceso**

El [plan de custodia](../scripts/rol-custodia.js) se obtiene con
`node scripts/rol-custodia.js --plan`. Imprime SQL y no se conecta a PostgreSQL.
Exige el control separado, las políticas del POS en vigor y un rol nuevo.
La instalación deja el rol sin contraseña y sin inicio de sesión. El ejecutor
debe contrastar el destino y los permisos antes de confirmar la transacción.
Verificar de nuevo el rol, las concesiones y las políticas después de restaurar.
El plan no se debe repetir en una instalación existente.

El [procedimiento privado](../scripts/custodia-plataforma.js) comprueba el rol
directo, el aislamiento, los permisos por columna y la seguridad por fila.
Un permiso adicional de alta impide el bloqueo por esta vía. El rol puede leer
el resumen de la contraseña para comprobarla, pero carece de permisos para
cambiarla, cambiar los permisos del titular, insertar identidades o crear sesiones.
La auditoría distingue bloqueo, solicitud y confirmación. Las políticas limitan
las filas a esas operaciones y a las combinaciones previstas de motivo y resultado.
El [ensayo aislado](../tests/entrada-panel/custodia-pos.cjs) comprueba también
los rechazos del POS y del custodio, la revocación y el factor de reemplazo.

Con autorización para ensayar el control en memoria, ejecutar desde la raíz
`bash tests/entrada-panel/ensayar-custodia.sh --confirmar-laboratorio`.
El [lanzador](../tests/entrada-panel/ensayar-custodia.sh) usa Linux, Bash,
Node 22, dependencias locales, PostgreSQL, Bubblewrap y un socket privado.
Comprueba también el supervisor de copias con reloj simulado. Exigir ocho
casos aprobados, sin omisiones y el mensaje de parada del laboratorio.
El ensayo no envía avisos ni prueba la posesión del medio externo real.

El rol técnico tiene capacidad para actualizar factores. Tratar su eventual
conexión como privilegiada. Restringirla al proceso privado de mantenimiento
durante un incidente aprobado. No entregarla al POS, a la web central ni a la
persona que solicita la recuperación. La verificación de la firma ocurre en el
proceso privado. No habilitar el acceso si falta una clave previamente custodiada,
un aviso por otra vía, una referencia horaria fiable o el cierre del panel.

**Actuación privada**

Las órdenes describen el contrato del gestor, sin permiso implícito para
ejecutarlas. Usar canales privados de proceso a proceso para el único objeto
JSON de entrada y cualquier salida con datos. No usar argumentos sensibles,
terminal, archivos, historial, trazas, registros de solicitudes ni chat.
Las aplicaciones de custodia y mantenimiento deben proteger el transporte
entre equipos. La firma comprueba autoría e integridad. El contenido sigue
siendo confidencial.

1. Con autorización específica, mantenimiento pasa `base`, `origen` y
   `titular` (UUID confirmado) a `node scripts/custodia-plataforma.js --bloquear`.
   Comprobar el evento `bloquear`, cierre de sesiones, consumo de retos y
   retirada de reservas. Si ya estaba bloqueado, contrastar el último evento
   con el acta antes de continuar. Mantener el mismo UUID.
2. Tras la verificación privada, enviar los mismos campos a
   `node scripts/custodia-plataforma.js --solicitar`. El gestor recibe una
   solicitud de cinco minutos. Se admite una vigente y hasta tres emitidas
   por titular en quince minutos. Ante discrepancias, detener el procedimiento.
3. En el equipo separado, `node scripts/firmar-custodia.js` recibe
   `solicitud`, `destino` y `privada` (PKCS#8 DER en Base64) del gestor.
   Formar `destino` con las tres referencias verificadas y `bloqueo`, el ID
   del último evento obtenido por el canal independiente. No copiar esos
   datos de la propia solicitud. Guardar en el gestor la nueva semilla y las
   ocho reservas de la autorización firmada. Configurar el autenticador limpio.
   La clave privada nunca se incluye en la autorización.
4. Entregar al proceso autorizado `node scripts/custodia-plataforma.js --confirmar`
   un objeto con `autorizacion` (la salida firmada íntegra), `password` vigente y
   `codigo` del nuevo autenticador. Una confirmación que alcanza el canje
   consume el reto incluso ante rechazo de firma, contraseña o código.
   Ante un fallo técnico, verificar el registro antes de decidir un reintento.
   Si no se confirma el resultado, conservar el cierre y conciliar el incidente.
5. Verificar los eventos `custodia.solicitar` y `custodia.confirmar`, vinculados
   por el ID de bloqueo. Verificar las ocho nuevas reservas, cero sesiones
   vigentes y los permisos originales. Avisar al titular por el canal
   independiente acordado y comprobar la recepción. No hay envío automático.
   Solo con autorización posterior, comprobar el ingreso desde cero con un
   código nuevo y el rechazo de la sesión previa. El permiso de dispositivo,
   si se usa certificado de cliente, se retira y renueva por separado.

La herramienta no cambia el esquema, asigna permisos ni habilita servicios.
Ante pérdida de confianza tras la confirmación, mantener cerrado el ingreso y
autorizar otro bloqueo del mismo titular. No restaurar sesiones anteriores.

Evidencia reproducible de PANEL-001 y PANEL-002 en las pruebas de
[autorización](../tests/unit/custodia-plataforma.test.js) y
[recuperación en PostgreSQL](../tests/integration/postgres-custodia-plataforma.test.js).

### Bloqueos posteriores a la copia de control

Una [restauración del control](RESPALDOS_S3.md#recuperación-independiente-de-control_plane)
puede coincidir con el inventario del respaldo y recuperar una identidad
activa que se bloqueó más tarde. Mantener el panel y las altas cerrados.
Antes de admitir tráfico, contrastar el instante del corte con un registro
independiente de incidentes, bloqueos y revocaciones. Si falta ese registro
o existe una diferencia sin explicar, mantener la copia aislada.

Para un bloqueo posterior confirmado, conciliar la identidad por UUID y
aplicar el bloqueo autorizado en la copia antes de iniciar la recuperación.
Comprobar cero sesiones, retos y reservas anteriores vigentes. Vincular la
autorización al bloqueo de ese destino y verificar que solo se consume una
vez. La recuperación debe preservar los permisos y la contraseña, emitir
ocho reservas nuevas y dejar cero sesiones. Conservar la trazabilidad sin
guardar material de autenticación. El bloqueo requiere intervención expresa.

El [ensayo D04 y D07](../tests/integration/postgres-custodia-restaurada.test.js)
necesita autorización para crear y retirar bases sintéticas. Usar Node 22,
`pg_dump` y `pg_restore` compatibles en el PATH y un clúster desechable
sin escucha TCP. Configurar `POSTGRES_TEST_URL` para la base de mantenimiento
`postgres` con los parámetros `host` (directorio del socket privado), `port`
y `user` explícitos y permiso de crear bases. Ejecutar en una copia aislada.

```bash
node --test --test-concurrency=1 tests/integration/postgres-custodia-restaurada.test.js tests/integration/postgres-custodia-plataforma.test.js tests/unit/custodia-plataforma.test.js
```

Exigir que se ejecute el caso de bloqueo posterior al corte. Si se omite,
la restauración queda pendiente. Verificar al terminar que se retiraron las
bases del ensayo. La firma en otro proceso de la misma máquina y el paso
TOTP simulado dejan pendientes la custodia externa y el reloj en destino.
