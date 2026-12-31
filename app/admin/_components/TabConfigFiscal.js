'use client';

import { useState } from 'react';
import { useAdminContext } from '../_context/AdminContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import Marca from './Marca';
import { 
    Settings, 
    Package, 
    Calendar, 
    Boxes, 
    Coffee, 
    Receipt,
    Bike
} from 'lucide-react';
import {
    guardarConfiguracionAction,
    guardarConfiguracionContableAction,
    guardarProveedorFiscalAction,
    guardarCodigoFiscalProductoAction
} from '../../../server/actions/admin.actions';

export default function TabConfigFiscal({
    datos,
    adminAutenticado,
    onConfiguracionGuardada,
    cargarTodo,
    setMensaje,
    setError,
    limpiarAlertas
}) {
    const adminCtx = useAdminContext?.();
    const usuarioActual = adminAutenticado || adminCtx?.adminAutenticado;
    const rolActual = usuarioActual?.rol;
    const esPropietarioODeveloper = rolActual === 'propietario' || rolActual === 'developer';

    const configActual = datos?.configuracionNegocio || {};

    // Estado Modalidad del Inventario
    const [cfgNombreNegocio, setCfgNombreNegocio] = useState(configActual.nombre_negocio || 'Mi Negocio');
    const [cfgModalidadNombre, setCfgModalidadNombre] = useState(configActual.modalidad_nombre || 'Venta de Artículos No Perecederos');
    const [cfgUsaVencimiento, setCfgUsaVencimiento] = useState(Boolean(configActual.usa_vencimiento ?? false));
    const [cfgUsaRecetas, setCfgUsaRecetas] = useState(Boolean(configActual.usa_recetas_ensamblaje ?? false));
    const [cfgHabilitaDelivery, setCfgHabilitaDelivery] = useState(Boolean(configActual.habilita_delivery ?? configActual.habilitaDelivery ?? false));

    // Estado Configuración Contable y Régimen Tributario
    const [cfgNitNegocio, setCfgNitNegocio] = useState(configActual.nit_negocio || '');
    const [cfgRegimenTributario, setCfgRegimenTributario] = useState(configActual.regimen_tributario || 'simplificado_control_interno');
    const [cfgEmiteFactura, setCfgEmiteFactura] = useState(Boolean(configActual.emite_factura));
    const [cfgIvaPorcentaje, setCfgIvaPorcentaje] = useState(String(configActual.iva_porcentaje ?? 13));
    const [cfgItPorcentaje, setCfgItPorcentaje] = useState(String(configActual.it_porcentaje ?? 3));
    const [cfgItBase, setCfgItBase] = useState(configActual.it_base || 'todas_las_ventas');
    const [cfgUsaRespaldoComprasEgresos, setCfgUsaRespaldoComprasEgresos] = useState(Boolean(configActual.usa_respaldo_compras_egresos ?? true));
    const [proveedorHabilitado, setProveedorHabilitado] = useState(Boolean(configActual.proveedor_fiscal_habilitado));
    const [modalidadAutorizada, setModalidadAutorizada] = useState(Boolean(configActual.modalidad_fiscal_autorizada));
    const [actividadSin, setActividadSin] = useState(configActual.actividad_economica_sin || '');
    const [sucursalFiscal, setSucursalFiscal] = useState(String(configActual.sucursal_fiscal ?? 0));
    const [puntoVentaFiscal, setPuntoVentaFiscal] = useState(String(configActual.punto_venta_fiscal ?? 0));
    const [productoFiscalId, setProductoFiscalId] = useState('');
    const [codigoProductoFiscal, setCodigoProductoFiscal] = useState('');
    const [codigoSin, setCodigoSin] = useState('');
    const [unidadSin, setUnidadSin] = useState('');

    function aplicarPlantillaModalidad(tipo) {
        if (tipo === 'no_perecedero') {
            setCfgModalidadNombre('Venta de Artículos No Perecederos');
            setCfgUsaVencimiento(false);
            setCfgUsaRecetas(false);
        } else if (tipo === 'perecedero') {
            setCfgModalidadNombre('Venta de Productos con Fecha de Vencimiento');
            setCfgUsaVencimiento(true);
            setCfgUsaRecetas(false);
        } else if (tipo === 'ensamblaje_no_perecedero') {
            setCfgModalidadNombre('Producción / Ensamblaje con Materiales No Perecederos');
            setCfgUsaVencimiento(false);
            setCfgUsaRecetas(true);
        } else if (tipo === 'elaboracion_perecedera') {
            setCfgModalidadNombre('Elaboración con Recetas e Insumos Perecederos');
            setCfgUsaVencimiento(true);
            setCfgUsaRecetas(true);
        }
    }

    async function handleGuardarConfiguracion(e) {
        e.preventDefault();
        limpiarAlertas?.();
        try {
            const res = await guardarConfiguracionAction({
                nombreNegocio: cfgNombreNegocio,
                modalidadNombre: cfgModalidadNombre,
                usaStockDirecto: true,
                usaVencimiento: cfgUsaVencimiento,
                usaRecetasEnsamblaje: cfgUsaRecetas,
                habilitaDelivery: cfgHabilitaDelivery,
                habilitaAppsComida: Boolean(configActual.habilita_apps_comida ?? false)
            });

            if (!res.ok) throw new Error(res.error || 'Error al guardar configuración de modalidad.');

            setMensaje?.(`Configuración de inventario guardada (${cfgModalidadNombre}). Los módulos se adaptaron automáticamente.`);
            await cargarTodo?.();
            onConfiguracionGuardada?.();
        } catch (err) {
            setError?.(err.message);
        }
    }

    async function handleGuardarConfiguracionContable(e) {
        e.preventDefault();
        limpiarAlertas?.();
        try {
            const res = await guardarConfiguracionContableAction({
                nombreNegocio: cfgNombreNegocio,
                nitNegocio: cfgNitNegocio,
                regimenTributario: cfgRegimenTributario,
                emiteFactura: cfgEmiteFactura,
                ivaPorcentaje: Number(cfgIvaPorcentaje || 13),
                itPorcentaje: Number(cfgItPorcentaje || 3),
                itBase: cfgItBase,
                usaRespaldoComprasEgresos: cfgUsaRespaldoComprasEgresos
            });

            if (!res.ok) throw new Error(res.error || 'Error al guardar la configuración contable.');

            setMensaje?.(`Configuración contable actualizada (${cfgRegimenTributario === 'regimen_general' ? 'Régimen General con Facturación' : 'Control Interno / Régimen Simplificado'}).`);
            await cargarTodo?.();
        } catch (err) {
            setError?.(err.message);
        }
    }

    async function handleGuardarProveedorFiscal(e) {
        e.preventDefault();
        limpiarAlertas?.();
        try {
            const res = await guardarProveedorFiscalAction({
                habilitado: proveedorHabilitado,
                modalidadAutorizada,
                nitNegocio: cfgNitNegocio,
                actividadEconomica: actividadSin,
                sucursal: Number(sucursalFiscal),
                puntoVenta: Number(puntoVentaFiscal)
            });
            if (!res.ok) throw new Error(res.error || 'No se pudo guardar el proveedor fiscal.');
            setMensaje?.('Configuración del proveedor fiscal guardada. Las solicitudes se mantienen pendientes hasta completar la habilitación y la validación piloto.');
            await cargarTodo?.();
        } catch (err) {
            setError?.(err.message);
        }
    }

    async function handleGuardarCodigoProducto(e) {
        e.preventDefault();
        limpiarAlertas?.();
        try {
            const res = await guardarCodigoFiscalProductoAction({ productoId: Number(productoFiscalId),
                codigoProducto: codigoProductoFiscal, codigoSin: Number(codigoSin), unidadSin: Number(unidadSin) });
            if (!res.ok) throw new Error(res.error || 'No se pudo homologar el producto.');
            setMensaje?.('Códigos fiscales del producto guardados.');
            await cargarTodo?.();
        } catch (err) { setError?.(err.message); }
    }

    return (
        <div className="flex min-w-0 flex-col gap-4">
            {/* ASISTENTE DE MODALIDAD DEL NEGOCIO */}
            <section className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-5">
                <h2 className="text-xl font-bold text-slate-900 mt-0 mb-1.5 flex items-center gap-2">
                    <Settings className="w-5 h-5 text-primary" />
                    <span>Modalidad de inventario</span>
                </h2>
                <p className="text-slate-600 text-sm mb-4">
                    Elige una modalidad para configurar el control de vencimientos y las recetas del negocio.
                </p>

                {/* 4 Plantillas por Funcionamiento */}
                <div className="mb-4 grid grid-cols-2 gap-2 lg:grid-cols-4 lg:gap-3">
                    <button
                        type="button"
                        onClick={() => aplicarPlantillaModalidad('no_perecedero')}
                        className={`flex min-w-0 flex-col gap-1 rounded-xl border p-2 text-left transition-colors sm:p-3.5 [&_svg]:hidden sm:[&_svg]:block ${
                            !cfgUsaVencimiento && !cfgUsaRecetas
                                ? 'border-primary bg-teal-50 ring-1 ring-primary'
                                : 'border-slate-300 bg-white hover:border-slate-400'
                        }`}
                    >
                        <div className="flex items-center gap-1.5">
                            <Package className="w-4 h-4 text-slate-700" />
                            <strong className="text-sm text-slate-900">1. Artículos No Perecederos</strong>
                        </div>
                        <span className="text-xs text-slate-600">
                            Compra y venta de artículos sin vencimiento ni elaboración.
                        </span>
                        <small className="mt-auto hidden text-xs font-medium text-primary sm:block">Ej: Repuestos de auto, ferretería, PC.</small>
                    </button>

                    <button
                        type="button"
                        onClick={() => aplicarPlantillaModalidad('perecedero')}
                        className={`flex min-w-0 flex-col gap-1 rounded-xl border p-2 text-left transition-colors sm:p-3.5 [&_svg]:hidden sm:[&_svg]:block ${
                            cfgUsaVencimiento && !cfgUsaRecetas
                                ? 'border-primary bg-teal-50 ring-1 ring-primary'
                                : 'border-slate-300 bg-white hover:border-slate-400'
                        }`}
                    >
                        <div className="flex items-center gap-1.5">
                            <Calendar className="w-4 h-4 text-slate-700" />
                            <strong className="text-sm text-slate-900">2. Productos con Vencimiento</strong>
                        </div>
                        <span className="text-xs text-slate-600">
                            Compra y venta con fecha de vencimiento informativa.
                        </span>
                        <small className="mt-auto hidden text-xs font-medium text-primary sm:block">Ej: Minimarket, farmacia, supermercado.</small>
                    </button>

                    <button
                        type="button"
                        onClick={() => aplicarPlantillaModalidad('ensamblaje_no_perecedero')}
                        className={`flex min-w-0 flex-col gap-1 rounded-xl border p-2 text-left transition-colors sm:p-3.5 [&_svg]:hidden sm:[&_svg]:block ${
                            !cfgUsaVencimiento && cfgUsaRecetas
                                ? 'border-primary bg-teal-50 ring-1 ring-primary'
                                : 'border-slate-300 bg-white hover:border-slate-400'
                        }`}
                    >
                        <div className="flex items-center gap-1.5">
                            <Boxes className="w-4 h-4 text-slate-700" />
                            <strong className="text-sm text-slate-900">3. Ensamblaje / Fabricación</strong>
                        </div>
                        <span className="text-xs text-slate-600">
                            Une piezas o materiales no perecederos para armar productos.
                        </span>
                        <small className="mt-auto hidden text-xs font-medium text-primary sm:block">Ej: Carpintería, armado de PCs, talleres.</small>
                    </button>

                    <button
                        type="button"
                        onClick={() => aplicarPlantillaModalidad('elaboracion_perecedera')}
                        className={`flex min-w-0 flex-col gap-1 rounded-xl border p-2 text-left transition-colors sm:p-3.5 [&_svg]:hidden sm:[&_svg]:block ${
                            cfgUsaVencimiento && cfgUsaRecetas
                                ? 'border-primary bg-teal-50 ring-1 ring-primary'
                                : 'border-slate-300 bg-white hover:border-slate-400'
                        }`}
                    >
                        <div className="flex items-center gap-1.5">
                            <Coffee className="w-4 h-4 text-slate-700" />
                            <strong className="text-sm text-slate-900">4. Elaboración Perecedera</strong>
                        </div>
                        <span className="text-xs text-slate-600">
                            Recetas con ingredientes que tienen caducidad.
                        </span>
                        <small className="mt-auto hidden text-xs font-medium text-primary sm:block">Ej: Cafetería, restaurante, panadería.</small>
                    </button>
                </div>

                <form onSubmit={handleGuardarConfiguracion} className="flex min-w-0 flex-col gap-3 rounded-xl bg-slate-50 p-3 sm:p-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <label className="text-sm font-semibold text-slate-800 flex flex-col gap-1">
                            Nombre del Negocio:
                            <Input
                                type="text"
                                required
                                value={cfgNombreNegocio}
                                onChange={(e) => setCfgNombreNegocio(e.target.value)}
                                className="bg-white"
                            />
                        </label>
                        <label className="text-sm font-semibold text-slate-800 flex flex-col gap-1">
                            Descripción de la Modalidad:
                            <Input
                                type="text"
                                required
                                value={cfgModalidadNombre}
                                onChange={(e) => setCfgModalidadNombre(e.target.value)}
                                className="bg-white"
                            />
                        </label>
                    </div>

                    <div className="flex flex-col gap-2.5 pt-2">
                        <strong className="text-sm text-slate-800">Interruptores de Funcionalidades de Inventario:</strong>
                        <label className="flex items-start gap-2.5 cursor-pointer text-xs text-slate-700">
                            <input
                                type="checkbox"
                                checked={cfgUsaVencimiento}
                                onChange={(e) => setCfgUsaVencimiento(e.target.checked)}
                                className="mt-0.5 rounded border-slate-300 text-primary focus:ring-sky-500"
                            />
                            <span>
                                <strong>Control de Fechas de Vencimiento:</strong> Permite registrar una fecha informativa de vencimiento en insumos (desactívalo para madera, repuestos de auto, piezas de PC o ferretería).
                            </span>
                        </label>

                        <label className="flex items-start gap-2.5 cursor-pointer text-xs text-slate-700">
                            <input
                                type="checkbox"
                                checked={cfgUsaRecetas}
                                onChange={(e) => setCfgUsaRecetas(e.target.checked)}
                                className="mt-0.5 rounded border-slate-300 text-primary focus:ring-sky-500"
                            />
                            <span>
                                <strong>Control de Ensamblaje / Recetas de Materiales (BOM):</strong> Habilita la bolsa de materiales/insumos para productos que se fabrican o ensamblan a partir de componentes.
                            </span>
                        </label>

                        <label className={`flex items-start gap-2.5 text-xs text-slate-700 ${!esPropietarioODeveloper ? 'cursor-not-allowed opacity-80' : 'cursor-pointer'}`}>
                            <input
                                type="checkbox"
                                checked={cfgHabilitaDelivery}
                                disabled={!esPropietarioODeveloper}
                                onChange={(e) => setCfgHabilitaDelivery(e.target.checked)}
                                className="mt-0.5 rounded border-slate-300 text-primary focus:ring-sky-500 disabled:opacity-50 disabled:cursor-not-allowed"
                            />
                            <div className="flex flex-col gap-0.5">
                                <div className="flex items-center gap-2 flex-wrap">
                                    <strong className="text-slate-800">Servicio de Envíos y Delivery (Mototaxi / Despachos Locales):</strong>
                                    {!esPropietarioODeveloper && (
                                        <Badge variant="outline" className="bg-amber-50 text-amber-800 border-amber-300 text-[10px] font-semibold py-0">
                                            Solo el Propietario(a) puede activar o desactivar este servicio
                                        </Badge>
                                    )}
                                </div>
                                <span className="text-slate-600">
                                    Habilita los cobros de pedidos por mototaxi. Puedes registrar el nombre del cliente, el teléfono y la dirección de entrega.
                                </span>
                            </div>
                        </label>
                    </div>

                    <Button type="submit" className="accion-principal mt-1 h-auto max-w-full whitespace-normal sm:self-start">
                        Guardar Modalidad y Continuar
                    </Button>
                </form>
            </section>

            {esPropietarioODeveloper && (
                <Marca configuracion={configActual}
                    onGuardada={() => cargarTodo?.(undefined, { mostrarCarga: false })} />
            )}

            {/* SECCIÓN CONFIGURACIÓN CONTABLE Y RÉGIMEN FISCAL */}
            <section className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-5">
                <div className="flex justify-between items-center mb-1 flex-wrap gap-2">
                    <h3 className="text-lg font-bold text-slate-900 m-0 flex items-center gap-2">
                        <Receipt className="w-5 h-5 text-slate-700" />
                        <span>Régimen Tributario y Configuración Fiscal (Bolivia)</span>
                    </h3>
                    <Badge
                        variant="outline"
                        className={
                            cfgRegimenTributario === 'regimen_general'
                                ? 'bg-blue-50 text-blue-800 border-blue-300 font-semibold'
                                : 'bg-amber-50 text-amber-800 border-amber-300 font-semibold'
                        }
                    >
                        {cfgRegimenTributario === 'regimen_general'
                            ? 'Régimen General (IVA / IT)'
                            : 'Régimen Simplificado (Sin IVA)'}
                    </Badge>
                </div>
                <p className="text-slate-600 text-sm mb-4">
                    Define las tasas tributarias aplicadas a los movimientos del negocio. Puedes alternar entre <strong>Control Interno (RTS)</strong> y <strong>Régimen General (IVA / IT)</strong>.
                </p>

                <form onSubmit={handleGuardarConfiguracionContable} className="flex min-w-0 flex-col gap-3 rounded-xl bg-slate-50 p-3 sm:p-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                        <label className="text-sm font-semibold text-slate-800 flex flex-col gap-1">
                            Régimen del Negocio:
                            <select
                                value={cfgRegimenTributario}
                                onChange={(e) => {
                                    const val = e.target.value;
                                    setCfgRegimenTributario(val);
                                    setCfgEmiteFactura(val === 'regimen_general');
                                }}
                                className="w-full h-9 rounded-md border border-slate-300 bg-white px-3 py-1 text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-slate-950"
                            >
                                <option value="simplificado_control_interno">Control Interno / Régimen Simplificado (Sin IVA)</option>
                                <option value="regimen_general">Régimen General (Facturación IVA / IT)</option>
                            </select>
                        </label>

                        <label className="text-sm font-semibold text-slate-800 flex flex-col gap-1">
                            NIT del Establecimiento (Opcional):
                            <Input
                                type="text"
                                placeholder="Ej. 1029384015"
                                value={cfgNitNegocio}
                                onChange={(e) => setCfgNitNegocio(e.target.value)}
                                className="bg-white"
                            />
                        </label>

                        {cfgRegimenTributario === 'regimen_general' && (
                            <>
                                <label className="text-sm font-semibold text-slate-800 flex flex-col gap-1">
                                    Alícuota IVA (%):
                                    <Input
                                        type="number"
                                        step="0.01"
                                        min="0"
                                        value={cfgIvaPorcentaje}
                                        onChange={(e) => setCfgIvaPorcentaje(e.target.value)}
                                        className="bg-white"
                                    />
                                </label>
                                <label className="text-sm font-semibold text-slate-800 flex flex-col gap-1">
                                    Alícuota IT (%):
                                    <Input
                                        type="number"
                                        step="0.01"
                                        min="0"
                                        value={cfgItPorcentaje}
                                        onChange={(e) => setCfgItPorcentaje(e.target.value)}
                                        className="bg-white"
                                    />
                                </label>
                                <label className="text-sm font-semibold text-slate-800 flex flex-col gap-1">
                                    Base Imponible del IT:
                                    <select
                                        value={cfgItBase}
                                        onChange={(e) => setCfgItBase(e.target.value)}
                                        className="w-full h-9 rounded-md border border-slate-300 bg-white px-3 py-1 text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-slate-950"
                                    >
                                        <option value="todas_las_ventas">Todas las ventas (Facturadas y no facturadas)</option>
                                        <option value="solo_facturadas">Solo ventas formalmente facturadas</option>
                                    </select>
                                </label>
                            </>
                        )}
                    </div>

                    <div className="flex flex-wrap gap-5 items-center pt-1">
                        <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                            <input
                                type="checkbox"
                                checked={cfgEmiteFactura}
                                onChange={(e) => setCfgEmiteFactura(e.target.checked)}
                                className="rounded border-slate-300 text-primary focus:ring-sky-500"
                            />
                            <span>Habilitar emisión de Factura Formal (con NIT/CI y Razón Social)</span>
                        </label>
                        <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                            <input
                                type="checkbox"
                                checked={cfgUsaRespaldoComprasEgresos}
                                onChange={(e) => setCfgUsaRespaldoComprasEgresos(e.target.checked)}
                                className="rounded border-slate-300 text-primary focus:ring-sky-500"
                            />
                            <span>Permitir registrar factura en Compras y Gastos (Crédito Fiscal)</span>
                        </label>
                    </div>

                    <Button type="submit" className="accion-principal mt-1 h-auto max-w-full whitespace-normal sm:self-start">
                        Actualizar Configuración Contable
                    </Button>
                </form>
            </section>
            {esPropietarioODeveloper && (
                <section className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-5">
                    <h2 className="text-lg font-bold text-slate-900">Proveedor fiscal por negocio</h2>
                    <p className="text-sm text-slate-600 mt-1 mb-4">La clave de Factura.bo se configura en el servidor para este negocio. Nunca se muestra en el POS. La emisión requiere autorización fiscal y validación piloto.</p>
                    <form onSubmit={handleGuardarProveedorFiscal} className="grid gap-3 sm:grid-cols-2">
                        <label className="text-sm">Actividad económica SIN
                            <Input value={actividadSin} onChange={(e) => setActividadSin(e.target.value)} />
                        </label>
                        <label className="text-sm">Sucursal
                            <Input type="number" min="0" value={sucursalFiscal} onChange={(e) => setSucursalFiscal(e.target.value)} />
                        </label>
                        <label className="text-sm">Punto de venta
                            <Input type="number" min="0" value={puntoVentaFiscal} onChange={(e) => setPuntoVentaFiscal(e.target.value)} />
                        </label>
                        <div className="flex flex-col gap-2 text-sm">
                            <label><input type="checkbox" checked={modalidadAutorizada} onChange={(e) => setModalidadAutorizada(e.target.checked)} /> Modalidad en línea autorizada por el SIN</label>
                            <label><input type="checkbox" checked={proveedorHabilitado} onChange={(e) => setProveedorHabilitado(e.target.checked)} /> Habilitar Factura.bo para este negocio</label>
                        </div>
                        <Button type="submit" className="min-h-11 max-w-full whitespace-normal sm:self-start">Guardar proveedor fiscal</Button>
                    </form>
                </section>
            )}
            {cfgRegimenTributario === 'regimen_general' && (
                <section className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-5">
                    <h2 className="text-lg font-bold text-slate-900">Homologación fiscal de productos</h2>
                    <p className="text-sm text-slate-600 mb-3">Use los códigos asignados en los catálogos SIN. Una venta con productos sin homologar queda pendiente.</p>
                    <form onSubmit={handleGuardarCodigoProducto} className="grid gap-3 sm:grid-cols-2">
                        <select className="border rounded-md p-2 text-sm" value={productoFiscalId} onChange={(e) => {
                            const id = e.target.value;
                            const producto = (datos?.productos || []).find((p) => String(p.id) === id);
                            setProductoFiscalId(id);
                            setCodigoProductoFiscal(producto?.codigo_producto_fiscal || '');
                            setCodigoSin(String(producto?.codigo_sin || ''));
                            setUnidadSin(String(producto?.unidad_medida_sin || ''));
                        }} required>
                            <option value="">Seleccione producto</option>
                            {(datos?.productos || []).map((producto) => <option key={producto.id} value={producto.id}>{producto.nombre}</option>)}
                        </select>
                        <Input placeholder="Código de producto" value={codigoProductoFiscal} onChange={(e) => setCodigoProductoFiscal(e.target.value)} required />
                        <Input type="number" min="1" placeholder="Código SIN" value={codigoSin} onChange={(e) => setCodigoSin(e.target.value)} required />
                        <Input type="number" min="1" placeholder="Unidad SIN" value={unidadSin} onChange={(e) => setUnidadSin(e.target.value)} required />
                        <Button type="submit" className="min-h-11 max-w-full whitespace-normal sm:self-start">Guardar códigos fiscales</Button>
                    </form>
                </section>
            )}
        </div>
    );
}
