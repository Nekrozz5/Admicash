# Documentación de Admicash

[Volver al proyecto](../README.md) · [Instalar la demo](COLABORACION.md#primera-instalación-paso-a-paso) · [Registrar una venta](COLABORACION.md#6-primera-venta-en-la-demo) · [Recuperar un cobro](VENTAS_OFFLINE.md#uso-y-recuperación)

## Caja y administración

| Necesito… | Dónde buscar |
| --- | --- |
| Entender quién puede hacer cada operación | [Roles y turnos](REGLAS_NEGOCIO.md#roles-configuración-y-turnos) · [Arqueos y reaperturas](REGLAS_NEGOCIO.md#arqueos-y-reaperturas) |
| Atender un pedido | [Mesas y división de cuentas](REGLAS_NEGOCIO.md#mesas-por-zona) · [Recogida en el local](REGLAS_NEGOCIO.md#pedidos-para-recoger-en-el-local) · [Ventas en espera](REGLAS_NEGOCIO.md#ventas-en-espera) |
| Resolver una incidencia de caja | [Conexión y cobros en revisión](VENTAS_OFFLINE.md) · [Anulaciones](REGLAS_NEGOCIO.md#pagos-importes-y-anulaciones) · [Devoluciones](REGLAS_NEGOCIO.md#devoluciones-parciales) · [Reimpresión](REGLAS_NEGOCIO.md#recibos-térmicos-de-caja) |
| Gestionar existencias y precios | [Catálogo, compras y Kardex](REGLAS_NEGOCIO.md#inventario-y-catálogo) · [Precio sugerido](REGLAS_NEGOCIO.md#precio-sugerido-y-punto-de-equilibrio) · [Márgenes](REGLAS_NEGOCIO.md#rentabilidad-por-hora-producto-y-categoría) |
| Revisar la información contable | [Reportes y exportaciones](ARQUITECTURA.md#reportes-contables-y-auditoría) · [Integridad histórica v10 y v11](CONTABILIDAD_B_V10.md) · [Factura.bo y validaciones pendientes](CONTABILIDAD_D_V12.md) |

## Desarrollo

| Tarea | Guías |
| --- | --- |
| Configurar WSL, PostgreSQL y credenciales propias | [Colaboración](COLABORACION.md) · [Plantilla local](../.env.example) · [Actualizar bases con datos](COLABORACION.md#actualizar-tus-bases-locales-cuando-llegue-una-migración) |
| Encontrar el código de un flujo | [Guía de desarrollo](../GUIA_DESARROLLO.md) · [Diagramas de funcionamiento](ESQUEMA_FUNCIONAMIENTO.md) · [Límites de imports](../CODING_STANDARDS.md) |
| Revisar las decisiones técnicas | [Arquitectura](ARQUITECTURA.md) · [Aislamiento por negocio](ARQUITECTURA_MULTI_TENANT.md) · [ADR-001 sobre PostgreSQL](ADR-001-POSTGRES-ONLY.md) · [Deuda técnica](DEUDA_TECNICA.md) |
| Preparar una contribución | [Criterios de revisión](../WORKFLOW_RULES.md) · [Plantilla del PR](../.github/pull_request_template.md) |
| Trabajar con asistentes | [AGENTS.md](../AGENTS.md) · [Contexto del proyecto](../.agents/PROJECT_CONTEXT.md) |

## Pruebas y calidad

- Para ejecutar [pruebas automatizadas](PRUEBAS.md#pruebas-automatizadas), consulta los comandos y los requisitos del entorno aislado.
- Consulta la [estrategia de pruebas](calidad/ESTRATEGIA_PRUEBAS.md) y la [matriz de cobertura](calidad/MATRIZ_COBERTURA.md) para localizar la evidencia de cada regla y las verificaciones pendientes.
- Antes de publicar, revisa los [recorridos manuales](calidad/PRUEBAS_MANUALES.md) y la [matriz de preparación](calidad/PRUEBAS_MANUALES.md#matriz-de-preparación-para-publicar).
- Para ensayar la pérdida del servidor y la recuperación, sigue la [guía de continuidad de dos cajas](../tests/continuidad/README.md).

## Plataforma y funciones reservadas

El panel del titular usa un acceso independiente de la administración de cada comercio. Los experimentos del laboratorio y las propuestas comerciales tienen alcances distintos.

| Alcance | Referencia |
| --- | --- |
| Piloto del titular | [Directorio y mensualidad manual](REGLAS_NEGOCIO.md#panel-central-de-admicash) · [Identidad y recuperación](SEGURIDAD.md#identidad-del-dueño-de-admicash) |
| Laboratorio | [Procesamiento de altas](ALTAS_PLATAFORMA.md) · [Primer propietario y configuración](REGLAS_NEGOCIO.md#primer-propietario) · [Sucursales](REGLAS_NEGOCIO.md#sucursales-en-laboratorio) |
| Propuestas y decisiones pendientes | [Modelo comercial y planes](MODELO_NEGOCIO_Y_PLANES.md) · [Funciones reservadas](FUNCIONES_OCULTAS_Y_RESERVADAS.md) · [PedidosYa en pausa](PEDIDOS_YA.md) · [Glosario de plataformas](../GLOSSARY.md) |

## Seguridad y operaciones

| Tarea | Referencia |
| --- | --- |
| Revisar accesos, secretos y controles del repositorio | [Seguridad](SEGURIDAD.md) · [Escaneos y resultados fechados](ESCANEOS_SEGURIDAD.md) |
| Operar el entorno de desarrollo | [AWS dev](AWS-DEV.md) · [Demo pública](AWS-DEV.md#demo-pública-en-ecs) · [Docker y ECS Fargate](DOCKER_ECS_FARGATE.md) |
| Respaldar y recuperar datos | [Respaldos y restauración](RESPALDOS_S3.md) · [Autorizar una base recuperada](RESPALDOS_S3.md#autorización-de-una-base-recuperada) |
| Revisar decisiones de infraestructura | [Red](RED_AWS_VPC_SUBREDES_SG.md) · [Contrato de integración](CONTRATO_INFRA_AWS.md) · [Plan de despliegue original](PLAN_AWS.md) |

## Documentación histórica

Estas evidencias describen la revisión y el entorno de cada ensayo. Para ejecutar una operación, consulta el procedimiento vigente de la sección anterior.

| Registro | Alcance |
| --- | --- |
| [Auditoría contable y tributaria](archive/AUDITORIA_CONTABLE_BOLIVIA.md) | Diagnóstico de fase A del 10 de diciembre de 2026. |
| [Migración cloud](ESTADO_MIGRACION_CLOUD.md) | Estado registrado el 10 de diciembre de 2026. |
| [Verificaciones RDS y ECS](EVIDENCIA_RDS_ECS_DEV.md) | Despliegue, migración y recuperación en desarrollo. |
| [Informes de ensayos](../.consultor/) | Restauración, mantenimiento, revisiones previas y validación funcional. |
