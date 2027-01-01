# Guía de desarrollo

Busca el flujo que quieres cambiar y empieza por los archivos de esa fila.
Para preparar el entorno, sigue la [guía de colaboración](docs/COLABORACION.md).

## Interfaz

| Cambio | Dónde empezar |
| --- | --- |
| Portal, accesos y presentación de Admicash | [Inicio](app/page.js), [layout raíz](app/layout.js), `components/Acceso.jsx` y [navegación de administración](app/admin/layout.js). Si cambias los recursos de marca, revisa la [prueba de empaquetado](docs/PRUEBAS.md#imágenes-en-copias-aisladas-de-la-aplicación). |
| Logo y colores de un negocio | [Editor de marca](app/admin/_components/Marca.js), [validación y contraste](app/admin/_lib/marca.js) y [prueba de aislamiento](tests/e2e/marca.spec.js). |
| Catálogo, carrito, cobro o entrega en el POS | [Pantalla POS](app/caja/pos/page.js), [componentes de caja](app/caja/_components/) y [hook del carrito](app/caja/_hooks/useCarrito.js). El formulario de cobro está en [ModalCobro](app/caja/_components/ModalCobro.js). |
| Turno, arqueo, movimientos o historial de caja | [Pantalla de movimientos](app/caja/movimientos/page.js) y [componentes de caja](app/caja/_components/). |
| Estado compartido del POS y cortes de conexión | [Conexión al servidor](components/ConexionServidor.js), [CajaContext](app/caja/_context/CajaContext.js), [ventas en espera](app/caja/_hooks/useVentasEnEspera.js) y [almacenamiento local](app/caja/_lib/espera-db.js). Consulta [Cortes y recuperación](docs/VENTAS_OFFLINE.md). |
| Mesas, reparto de la cuenta y pedidos para recoger | [Mesas](app/caja/_components/Mesas.js), [traslados](app/caja/_components/Traslados.js), [división de cuentas](server/repositories/division.repo.js) y [agenda de recogida](app/caja/_components/Retiro.js). |
| Catálogo, insumos, usuarios, arqueos o configuración administrativa | [Subrutas de administración](app/admin/) y [componentes de administración](app/admin/_components/). |
| Lector de barras y etiquetas | [Lectura en el POS](app/caja/_components/Barras.js), [resolución del código](server/repositories/barras.repo.js) y [lotes de etiquetas](app/admin/_components/Etiquetas.js). |
| Costos, márgenes, metas y avisos | [Inteligencia y alertas](app/admin/_components/TabInteligenciaNegocio.js), [simulador](app/admin/_components/Simulador.js), [servicios](app/admin/_components/Servicios.js) y [reglas de avisos](app/admin/_components/Anomalias.js). |
| Estilos globales o componentes reutilizables | [Estilos globales](app/globals.css) y [componentes UI](components/ui/). |

## Servidor y datos

| Cambio | Dónde empezar |
| --- | --- |
| Cobro, pagos, consumo de insumos o anulación | [Acciones de ventas](server/actions/ventas.actions.js), [repositorio de ventas](server/repositories/ventas.repo.js) y [planificación de consumo](server/domain/consumo.js). |
| Recibos internos y devoluciones | [Lectura de tickets](server/repositories/tickets.repo.js), [acciones de devolución](server/actions/devoluciones.actions.js) y [reembolso y reposición](server/repositories/devoluciones.repo.js). |
| Apertura, cierre o reapertura de turno | [Acciones de turnos](server/actions/turnos.actions.js) y [repositorio de cajas](server/repositories/cajas.repo.js). |
| Recetas, combos, presentaciones, compras o mermas | [Acciones de catálogo](server/actions/catalogo.actions.js), [repositorio de catálogo](server/repositories/catalogo.repo.js), [acciones de inventario](server/actions/inventario.actions.js) y [repositorio de inventario](server/repositories/inventario.repo.js). |
| Abastecimiento y control físico | [Órdenes y recepciones](server/repositories/ordenes.repo.js), [precios](server/repositories/precios.repo.js), [conteo](server/repositories/conteo.repo.js), [producción](server/repositories/intermedios.repo.js) y [adjuntos](server/repositories/adjuntos.repo.js). |
| Consultas de reportes, archivos descargables y PDF | [Ruta HTTP de reportes](app/api/reportes/route.js), [repositorio de reportes](server/repositories/reportes.repo.js), [libro Excel](server/reportes/excel-workbook.js) y [exportación PDF de turno](app/admin/exportarPDF.js). |
| Emisión, conciliación o anulación fiscal | [Módulo del proveedor fiscal](server/fiscal/) y [configuración fiscal en administración](app/admin/_components/TabConfigFiscal.js). Consulta [Contabilidad D v12](docs/CONTABILIDAD_D_V12.md). |
| Credenciales, sesiones o autenticación del POS | [Sesión](server/lib/sesion.js), [repositorio de autenticación](server/repositories/auth.repo.js) y [ruta de autenticación](app/api/auth/route.js). Consulta [Seguridad](docs/SEGURIDAD.md#controles-de-aplicación-y-despliegue). |
| Correo de cierre y destinatarios | [Acciones de turnos](server/actions/turnos.actions.js), [acciones de notificaciones](server/actions/notificaciones.actions.js), [procesador de cierres](server/lib/procesador-correos-cierre.js) y [servicio SMTP](server/lib/mailer.js). |
| Tareas periódicas | [Arranque](instrumentation.js), [avisos de anomalías](server/lib/procesador-anomalias.js) y [reporte diario](server/lib/procesador-reporte-diario.js). Comprueba el [modo de programación](docs/ARQUITECTURA.md#programación-del-reporte-diario). |
| Nuevo campo o índice en una base operativa | [Migraciones del tenant](database/migraciones-tenant.js). Verifica la versión nueva en bases de prueba aisladas. |
| Cambio al registro central o al aprovisionamiento | [Migraciones de control](database/migraciones-control.js) y [aprovisionamiento](database/provisionar-tenant.js). |

## Negocios y panel central

| Cambio | Dónde empezar |
| --- | --- |
| Selección de negocio y aislamiento | [Proxy](proxy.js), [validación del host](server/tenancy/host-plataforma.js), [contexto](server/tenancy/tenant-context.js) y [registro](server/tenancy/tenant-registry.js). |
| Acceso del titular | [Panel central](app/plataforma/page.js), [sesión de plataforma](server/lib/sesion-plataforma.js) y [permisos del piloto](docs/REGLAS_NEGOCIO.md#panel-central-de-admicash). |
| Mensualidad manual | [Reglas de calendario](server/domain/vigencia-manual.js), [acciones](server/actions/vigencia-manual.actions.js) y [registro de decisiones](server/repositories/vigencia-manual.repo.js). |
| Incorporación del primer propietario | [Alcance del laboratorio](docs/ALTAS_PLATAFORMA.md), [procesador de altas](scripts/procesar-altas.js), [invitaciones](server/repositories/invitaciones.repo.js) y [asistente](app/activar/). |

## Antes de integrar

- Para cambios de comportamiento, consulta las [reglas de negocio](docs/REGLAS_NEGOCIO.md).
- Para cambios en transacciones o dependencias, consulta [Arquitectura](docs/ARQUITECTURA.md) y los [límites de imports](CODING_STANDARDS.md).
- Para elegir qué ejecutar y cómo registrar la evidencia, consulta [Pruebas](docs/PRUEBAS.md) y la [definición de hecho del PR](WORKFLOW_RULES.md).
