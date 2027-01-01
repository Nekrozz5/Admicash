# Esquema de funcionamiento

Estos diagramas muestran el recorrido de una petición protegida y de una venta.
Consulta [Arquitectura](ARQUITECTURA.md) para las responsabilidades de cada
capa, las transacciones y el versionado del esquema.

## Petición, negocio y sesión

```mermaid
flowchart TD
    U[Navegador] --> N{Host y ruta}
    N -->|Negocio| H[Resolver subdominio en el servidor]
    H --> C[(Registro central de negocios)]
    C -->|Negocio activo| S[Comprobar base, sesión y permisos]
    S -->|Autorizado| A[Acción o consulta del POS]
    A --> D[(Base operativa del negocio)]
    N -->|Panel habilitado| P[Comprobar acceso y sesión del titular]
    P -->|Autorizado| T[(Datos del panel en control)]
    N -->|Panel desactivado| X[404]
```

La caja y la administración del comercio comparten la base operativa. El
[panel del titular](REGLAS_NEGOCIO.md#panel-central-de-admicash) consulta
el directorio y la vigencia en control. Cada entrada verifica su propia sesión.
Consulta [el flujo de servidor](ARQUITECTURA.md#petición-y-contexto-del-negocio).

## Venta, inventario y factura

```mermaid
flowchart TD
    P[Carrito y cobro] -->|Servidor disponible| V[registrarVentaAction]
    P -->|Sin conexión| I[Pausa hasta recuperar conexión]
    V -->|Respuesta perdida| D[Comprobar el cobro]
    D -->|Reintento manual con la misma clave| V
    V --> R[registrarVentaCompleta]
    R --> B{¿La clave ya identifica una venta?}
    B -->|Reintento autorizado| OK[Recuperar el movimiento original]
    B -->|Otro operador o turno| ERR[Rechazar el reintento]
    B -->|Clave nueva| TX[Validar y registrar en la transacción del negocio]
    TX --> M[movimientos y movimientos_pagos]
    TX --> K[Consumo de insumos y Kardex]
    TX --> F{¿Se pidió factura?}
    F -- Sí --> SF[solicitudes_fiscales pendiente]
    F -- No --> RI[Recibo interno]
    SF --> COMMIT[Confirmar transacción]
    M --> COMMIT
    K --> COMMIT
    RI --> COMMIT
    COMMIT --> Q{¿Existe solicitud fiscal?}
    Q -- No --> DONE[Venta con recibo interno]
    Q -- Sí --> H{Proveedor habilitado y credencial propia válida}
    H -- No --> PE[Solicitud pendiente y venta conservada]
    H -- Sí --> API[Consultar cuenta y emitir con Factura.bo]
    API --> E{Resultado verificado}
    E -- Mock local --> SIM[Simulación sin valor fiscal]
    E -- Emisión confirmada --> EM[Número y CUF auditados]
    E -- Error o respuesta incierta --> INC[Revisar la solicitud y conciliar]
```

Consulta [Cortes y recuperación](VENTAS_OFFLINE.md) para revisar un cobro
incierto y [Contabilidad D v12](CONTABILIDAD_D_V12.md) para la conciliación
fiscal y su estado de activación.

## Esquema de datos y operación

| Área | Datos principales | Regla |
| --- | --- | --- |
| Registro central | `control_tenants` | Identifica negocio, base, estado técnico y versión aplicada. La mensualidad manual del piloto se registra por separado. |
| Acceso | `usuarios`, `sesiones_admin`, `dispositivos_pos` | Sesiones y permisos se validan en el servidor. |
| Caja | `cajas_fisicas`, `cajas`, `movimientos`, `movimientos_pagos` | Cada estación admite un turno abierto a la vez. Los pagos se desglosan por medio. |
| Pedidos | `cuentas_mesa`, `divisiones_mesa`, `pedidos_retiro` | Los pedidos compartidos se guardan en servidor. Los [borradores en espera](VENTAS_OFFLINE.md#borradores-y-cobros-en-revisión) quedan en el perfil del navegador. |
| Catálogo e inventario | `productos`, `recetas`, `insumos`, `movimientos_insumos` | `insumos.stock_actual` es el saldo físico; el Kardex registra sus cambios. |
| Fiscal | `configuracion_negocio`, `solicitudes_fiscales`, `intentos_fiscales`, `ajustes_fiscales` | Cada negocio decide su habilitación; la respuesta externa se concilia antes de confirmar. |
| Avisos internos | `avisos`, `avisos_lecturas` | Cada destinatario conserva su propio estado de lectura. |
| Correo | `correos_cierre`, `reportes_diarios`, `envios_diarios` | El correo de arqueo y el resumen diario tienen colas independientes. |
