# Escaneos y revisiones de seguridad

Los flujos [Security scans](../.github/workflows/security.yml) y [Security services](../.github/workflows/security-services.yml) se ejecutan en push, pull request, cada lunes y manualmente. En push y pull request, Gitleaks y Betterleaks revisan los commits nuevos. La ejecución programada o manual revisa el historial completo. Consulta los [comandos de cada control](SEGURIDAD.md) y el resultado de la revisión que quieres publicar.

| Control | Herramienta | Activación |
| --- | --- | --- |
| Secretos en commits nuevos; auditoría semanal del historial completo | Gitleaks y Betterleaks | Automática |
| SAST de JavaScript y archivos compatibles | Semgrep y CodeQL | Automática; CodeQL requiere que GitHub permita Code scanning para el repositorio |
| SCA de dependencias npm instaladas | OWASP Dependency-Check | Automática; instala con `npm ci --ignore-scripts` y usa la imagen oficial con base NVD actualizada periódicamente |
| Imagen de ejecución para Linux amd64 | Grype | Automática sobre la imagen construida en el flujo. Consulta el [alcance del análisis de imagen](SEGURIDAD.md#artefactos-del-build-y-escaneo-de-imagen). |
| SAST y SCA adicional | SonarQube Cloud | Definir `SONAR_PROJECT_KEY`, `SONAR_ORGANIZATION` y `SONAR_TOKEN`; SCA requiere la licencia correspondiente |
| SCA adicional | Snyk | Definir `SNYK_TOKEN` |

Los tokens se guardan en **GitHub Actions → Secrets**. `SONAR_PROJECT_KEY` y `SONAR_ORGANIZATION` se guardan en **Variables**. Para SonarQube Server se debe cambiar `SONAR_HOST_URL` y ajustar la identificación del proyecto.

Si falta una variable requerida o el token del servicio no está disponible en esa ejecución, el resumen de **Security services** muestra **omitido** y GitHub Actions omite el job de escaneo correspondiente. Cuando la configuración está disponible, el resultado se consulta en el job de ese escáner.

El hook `.githooks/pre-commit` está activo en el clon verificado con `core.hooksPath=.githooks`. Escanea el contenido en staging con Gitleaks cuando Docker está disponible. Si Docker no está disponible, el hook indica **omitido** y permite continuar el commit.

Los análisis de secretos ocultan los valores detectados en la salida. Si aparece un secreto real, revocarlo o rotarlo y revisar su uso antes de tratar el hallazgo. Un secreto borrado del archivo actual puede seguir presente en el historial de Git. Los reportes de OWASP se conservan 7 días como artefactos de Actions; revisar el acceso a ellos si revelan detalles internos. Su imagen contiene datos NVD precargados y se actualiza periódicamente; el escaneo usa esa base sin descargarla de nuevo.

Los escaneos automáticos cubren el checkout enviado a GitHub. Los archivos locales ignorados, como `.env.local`, no se suben ni se analizan allí. Los resultados requieren revisión humana para distinguir vulnerabilidades explotables y falsos positivos.

## Corrección del 13 de diciembre de 2026

Se actualizó `shadcn` a 4.24.1 y se ubicó en dependencias de desarrollo. Se actualizaron las dependencias transitivas corregidas, incluidos `cross-spawn` 7.1.2 y `undici` 7.30.5. Para `exceljs` se fijaron `unzipper` 0.12.5 y `uuid` 11.1.1 mediante `overrides`. `npm audit` pasó de 15 alertas (4 altas o críticas) a 5 moderadas, todas relacionadas con la cadena `exceljs` → `archiver` → `glob`. El mismo resultado se obtuvo al excluir dependencias de desarrollo.

`exceljs` sigue en 4.4.0 porque no hay una versión corregida de su paquete original. El código de producción solo crea libros y llama a `xlsx.writeBuffer()`; no carga archivos XLSX externos, no usa el lector o escritor por streaming y no llama a `addImage()`. La excepción en `security/dependency-check-suppressions.xml` está limitada a diez CVE de esa versión y expira el 13 de marzo de 2027. Si se agrega lectura de libros externos, imágenes o streaming, hay que quitar la excepción antes de introducir esa función. Los avisos moderados de `glob` siguen visibles en `npm audit`; no se fuerza una actualización incompatible de esa cadena.

El historial conserva las coincidencias detectadas el 12 de diciembre. Los escaneos completos programados las siguen reportando; no se ha reescrito el historial ni se han ocultado con una lista general de exclusiones.

## Verificación con Docker (13 de diciembre de 2026)

Se revisaron las coincidencias del contenido actual antes de preparar un historial nuevo. Las URL de los ejemplos se sustituyeron por marcadores que no parecen credenciales. Las URL sintéticas de las pruebas y los UUID de `startedBy` de los scripts de ensayo llevan `gitleaks:allow` solo en sus líneas concretas; no son credenciales. Un escaneo de los archivos versionados actuales, sin `.git`, terminó sin hallazgos tanto con Gitleaks 8.30.1 como con Betterleaks 2.0.0-rc.16. El historial publicado aún requiere limpieza por separado.

Se ejecutó OWASP Dependency-Check 13.0.0 después de `npm ci --ignore-scripts`, escaneando `package-lock.json` y `node_modules` con la excepción acotada. Terminó con código 0 y generó un reporte que incluye los avisos suprimidos de `exceljs`. Se corrigió el workflow para instalar las dependencias antes de escanear: el lockfile solo, sin paquetes instalados, no proporcionaba cobertura suficiente.

## Primera ejecución local (12 de diciembre de 2026)

Se ejecutaron los escáneres disponibles en WSL. Los valores detectados por los escáneres de secretos se ocultaron en sus registros locales, que permanecen en `scratch/security-scans/` y no se versionan.

| Escáner | Resultado |
| --- | --- |
| Gitleaks | 21 posibles secretos en el historial; 3 en el contenido del commit actual; 0 en el diff local |
| Betterleaks | 40 posibles secretos en el historial; 17 en el contenido del commit actual; 0 en el diff local |
| Semgrep | 0 hallazgos; 24 reglas aplicadas a 286 archivos |
| OWASP Dependency-Check | 5 paquetes señalados con CVSS ≥ 7: `cross-spawn`, `exceljs`, `undici`, `unzipper` y `uuid` |
| CodeQL | Pendiente de ejecutar en GitHub Actions |
| SonarQube y Snyk | Pendientes de credenciales de sus servicios |

Los hallazgos de secretos actuales se concentran en ejemplos, pruebas, documentación y dos scripts de operación. El historial también contiene artefactos antiguos de `.next/`. Las coincidencias no se han validado como credenciales activas y no se han añadido exclusiones. En dependencias, `exceljs` es directa de producción; `unzipper` y `uuid` llegan mediante `exceljs`. `cross-spawn` y `undici` llegan por `shadcn` y sus dependencias de desarrollo. Se debe revisar cada alerta y actualizar o sustituir los paquetes afectados según el reporte HTML local de OWASP.

## Revisión del 23 de noviembre de 2026

La rama `codex/seguridad-endurecimiento` introdujo el cifrado SMTP, los
contadores persistentes de acceso, las sesiones administrativas revocables y
la limitación del selector público a cajeros activos. La revisión registró
compilación e integración PostgreSQL satisfactorias, 37 de 37 pasos del
simulador y dos pruebas SMTP aprobadas. La verificación de revocación
administrativa fue parcial. El análisis de dependencias de producción
registró seis vulnerabilidades moderadas.

La revisión dejó abierta la decisión de exponer un cierre de todas las sesiones
y señaló la dependencia del proxy para identificar la IP. Los procedimientos
actuales están en [Controles de aplicación y despliegue](SEGURIDAD.md#controles-de-aplicación-y-despliegue)
y [Credencial técnica del negocio](SEGURIDAD.md#credencial-técnica-del-negocio).
