# Admicash

Punto de venta web para cafeterías, restaurantes y comercios. Desde el navegador puedes tomar un pedido, cobrarlo, descontar los ingredientes de la receta y comprobar el resultado en el cierre de caja.

[Probar la demo local](#inicio-rápido-para-desarrollo-local) · [Documentación](docs/README.md) · [Arquitectura](docs/ESQUEMA_FUNCIONAMIENTO.md) · [Guía de desarrollo](GUIA_DESARROLLO.md)

## Qué puedes hacer

| Área | Operaciones |
| --- | --- |
| [Caja](docs/REGLAS_NEGOCIO.md#roles-configuración-y-turnos) | Abrir turnos, cobrar en efectivo, QR o pago mixto, imprimir recibos internos y cerrar con arqueo ciego. |
| [Pedidos](docs/REGLAS_NEGOCIO.md#mesas-por-zona) | Atender mesas, dividir cuentas, dejar ventas en espera y preparar pedidos para recoger en el local. |
| [Inventario](docs/REGLAS_NEGOCIO.md#inventario-y-catálogo) | Gestionar compras, recetas, combos, códigos de barras, mermas y conteos. Consultar cada movimiento en el Kardex. |
| [Administración](docs/REGLAS_NEGOCIO.md#rentabilidad-por-hora-producto-y-categoría) | Revisar ventas, costos y márgenes, comparar periodos, administrar usuarios y exportar reportes en Excel y PDF. |

**La caja requiere conexión.** Los pedidos en espera son borradores sin cobrar. Si se interrumpe la respuesta al confirmar un pago, sigue el [procedimiento de recuperación](docs/VENTAS_OFFLINE.md) antes de intentar otro cobro.

## Inicio rápido para desarrollo local

Necesitas WSL, Node.js en la versión del [Dockerfile](Dockerfile), npm, OpenSSL y PostgreSQL con un rol local que pueda crear bases. La demo usa datos ficticios y credenciales que eliges tú.

1. [Instala las dependencias](docs/COLABORACION.md#1-clonar-el-código-e-instalar-paquetes) con `npm ci` y [crea la base de control](docs/COLABORACION.md#2-crear-solo-la-base-de-control).
2. [Configura `.env.local`](docs/COLABORACION.md#3-preparar-envlocal) a partir de [la plantilla](.env.example). Comprueba que las conexiones sean locales.
3. Para una **demo nueva**, ejecuta estos comandos desde la raíz. Si alguno falla, consulta los [problemas frecuentes](docs/COLABORACION.md#problemas-frecuentes) antes de continuar.

   ```bash
   npm run migrate:control
   npm run demo:seed
   npm run dev
   ```

4. Abre [demo.localhost:3000](http://demo.localhost:3000). Entra en Administración como `carlos`, empareja la terminal y usa el turno abierto de `marcos` para [hacer tu primera venta](docs/COLABORACION.md#5-primer-acceso-como-propietario-y-cajero).

Si ya tienes datos, sigue la [actualización de bases existentes](docs/COLABORACION.md#actualizar-tus-bases-locales-cuando-llegue-una-migración). Reserva la carga de datos de ejemplo para una instalación vacía.

## Estado del proyecto

- **Aplicación.** Next.js con App Router, React y PostgreSQL. Cada negocio tiene su propia base operativa. El [registro central](docs/ARQUITECTURA_MULTI_TENANT.md) identifica el negocio por subdominio.
- **Versiones.** [package.json](package.json) indica la versión del código. El [historial de migraciones](database/migraciones-tenant.js) llega a v30. Comprueba la versión aplicada en cada base por separado.
- **Facturación.** El recibo interno carece de valor fiscal. La integración con Factura.bo requiere [validación con SIAT piloto](docs/CONTABILIDAD_D_V12.md) antes de habilitar la emisión real.
- **Panel central.** El [acceso del titular](docs/REGLAS_NEGOCIO.md#panel-central-de-admicash) es independiente del POS y permanece desactivado en la demo local. Las [altas de negocios](docs/ALTAS_PLATAFORMA.md) se ensayan en laboratorio.

## Trabajar en el repositorio

| Tarea | Referencia |
| --- | --- |
| Localizar un módulo o revisar sus dependencias | [Mapa del código](GUIA_DESARROLLO.md) · [Límites de imports](CODING_STANDARDS.md) |
| Verificar cambios | [Pruebas y requisitos](docs/PRUEBAS.md#pruebas-automatizadas) · [Matriz de cobertura](docs/calidad/MATRIZ_COBERTURA.md) |
| Preparar un cambio para revisión | [Criterios del PR](WORKFLOW_RULES.md) · [Seguridad](docs/SEGURIDAD.md) · [Instrucciones para asistentes](AGENTS.md) |
| Operar una instalación | [Respaldos y restauración](docs/RESPALDOS_S3.md) · [Entorno de desarrollo en AWS](docs/AWS-DEV.md) |

Los [scripts de npm](package.json) incluyen `npm run docs:check` para la documentación, `npm test` para las unitarias y `npm run test:all` para la secuencia de unitarias, integración, simulación y navegador. Esta última necesita [PostgreSQL de pruebas y Chromium](docs/PRUEBAS.md#integración-simulación-y-e2e).
