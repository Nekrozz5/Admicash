<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="biblioteca-imagenes/correccion/admicash-1-panel-marino-660.png">
    <img src="biblioteca-imagenes/correccion/admicash-3-logotipo-528.webp" alt="Admicash" width="320">
  </picture>
</h1>

<div align="center">

**Punto de venta web para cafeterías, restaurantes y comercios**

![Next.js](https://img.shields.io/badge/Next.js-012233?style=flat&logo=nextdotjs&logoColor=ffffff)
![React](https://img.shields.io/badge/React-012233?style=flat&logo=react&logoColor=61dafb)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-012233?style=flat&logo=postgresql&logoColor=83c8ff)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-012233?style=flat&logo=tailwindcss&logoColor=36d4ed)

[![Calidad en main](https://github.com/Nekrozz5/Admicash/actions/workflows/quality.yml/badge.svg?branch=main)](https://github.com/Nekrozz5/Admicash/actions/workflows/quality.yml?query=branch%3Amain)
[![Análisis de seguridad en main](https://github.com/Nekrozz5/Admicash/actions/workflows/security.yml/badge.svg?branch=main)](https://github.com/Nekrozz5/Admicash/actions/workflows/security.yml?query=branch%3Amain)

[Ver una venta](#una-venta-en-la-demo) · [Probar la demo local](#inicio-rápido-para-desarrollo-local) · [Arquitectura](#arquitectura) · [Documentación](docs/README.md) · [Guía de desarrollo](GUIA_DESARROLLO.md) · [Seguridad](SECURITY.md)

</div>

[![Caja de Admicash con el catálogo de la cafetería y un pedido de dos americanos, un latte con leche de avena y un combo por Bs 57,50](docs/imagenes/punto-de-venta.webp)](docs/imagenes/punto-de-venta.webp)

## Una venta en la demo

Un cliente compra una kombucha de **Bs 15** y paga con **Bs 20**. La caja calcula **Bs 5** de cambio. Al confirmar el cobro, Admicash registra el pago y descuenta una botella del inventario.

<details>
<summary><strong>Ver el cobro paso a paso</strong> · GIF de 12 segundos</summary>

![El cajero busca Kombucha Frutos Rojos, agrega una unidad, selecciona Bs 20 en efectivo y confirma el cobro. El ticket 20 muestra Bs 5 de cambio.](docs/imagenes/venta.gif)

</details>

El [historial de inventario (Kardex)](docs/imagenes/kardex.webp) muestra cómo el ticket **n.º 20** redujo las existencias de 45 a 44 botellas. Puedes [repetir esta venta](docs/COLABORACION.md#6-primera-venta-en-la-demo) con los datos ficticios de la demo local.

## Qué puedes hacer

Puedes vender en el mostrador, atender [mesas por zona](docs/REGLAS_NEGOCIO.md#mesas-por-zona), dividir cuentas y preparar [pedidos para recoger](docs/REGLAS_NEGOCIO.md#pedidos-para-recoger-en-el-local). Al cobrar el latte de la portada, por ejemplo, Admicash descuenta del inventario la leche de avena que pidió el cliente.

| [Caja y cobros](docs/REGLAS_NEGOCIO.md#pagos-importes-y-anulaciones) | [Ventas y cierre de turno](docs/REGLAS_NEGOCIO.md#arqueos-y-reaperturas) |
| :--- | :--- |
| [![Pago de Bs 57,50 dividido entre efectivo y QR](docs/imagenes/pago-mixto.webp)](docs/imagenes/pago-mixto.webp) | [![Gráficos de ingresos por producto, métodos de pago y movimientos del turno](docs/imagenes/resumen-del-turno.webp)](docs/imagenes/resumen-del-turno.webp) |
| Abre un turno, cobra en efectivo, por QR o con pago mixto e imprime el [recibo interno](docs/REGLAS_NEGOCIO.md#recibos-térmicos-de-caja). | El cajero cierra con arqueo ciego. Administración revisa los movimientos y las diferencias. |

| [Inventario y catálogo](docs/REGLAS_NEGOCIO.md#inventario-y-catálogo) | [Rentabilidad](docs/REGLAS_NEGOCIO.md#rentabilidad-por-hora-producto-y-categoría) |
| :--- | :--- |
| [![Existencias de la cafetería con alertas de reposición y vencimiento](docs/imagenes/inventario.webp)](docs/imagenes/inventario.webp) | [![Comparación de ingresos, costos y margen bruto de ocho productos](docs/imagenes/rentabilidad.webp)](docs/imagenes/rentabilidad.webp) |
| Gestiona compras, recetas, combos, códigos de barras, mermas y conteos. | Compara periodos, identifica qué productos dejan más margen y exporta reportes en Excel y PDF. |

Desde Administración también puedes gestionar [usuarios, roles y permisos](docs/REGLAS_NEGOCIO.md#roles-configuración-y-turnos).

> **La caja requiere conexión.** Los pedidos en espera son borradores sin cobrar. Si se interrumpe la respuesta al confirmar un pago, sigue el [procedimiento de recuperación](docs/VENTAS_OFFLINE.md#uso-y-recuperación) antes de intentar otro cobro.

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

## Arquitectura

Caja y Administración comparten una aplicación React con [Next.js App Router](docs/ARQUITECTURA.md#capas-y-dependencias). El servidor identifica el negocio por su subdominio, consulta el registro central y comprueba la sesión y los permisos. Cada negocio tiene su propia base de datos PostgreSQL.

```mermaid
flowchart LR
    Caja[Caja] --> App[Next.js]
    Admin[Administración] --> App
    App -->|Subdominio| Registro[(Registro central)]
    App -->|Sesión y permisos| POS[Operaciones del negocio]
    POS --> Datos[(PostgreSQL del negocio)]
    classDef interfaz fill:#e0f6f3,stroke:#007974,color:#012233
    classDef servidor fill:#012233,stroke:#00aaa6,color:#fff
    class Caja,Admin interfaz
    class App,POS servidor
```

[Cómo se valida una petición](docs/ESQUEMA_FUNCIONAMIENTO.md#petición-negocio-y-sesión) · [Cómo se registra una venta](docs/ESQUEMA_FUNCIONAMIENTO.md#venta-inventario-y-factura) · [Aislamiento entre negocios](docs/ARQUITECTURA_MULTI_TENANT.md)

## Estado del proyecto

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
