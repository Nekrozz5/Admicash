'use client';

import { useState, useEffect } from 'react';
import { bolivianosACentavos } from '../../../lib/dinero';
import {
    registrarEgresoAction,
    registrarIngresoEfectivoAction
} from '../../../server/actions/ventas.actions';
import {
    ArrowDownCircle,
    ArrowUpCircle,
    Banknote,
    Receipt,
    X
} from 'lucide-react';
import { useCaja } from '../_context/CajaContext';

export default function ModalMovimientosEfectivo({
    isOpen = true,
    isModal = true,
    tipoInicial = 'ingreso',
    onClose,
    cajaAbierta,
    usuarioActual,
    configuracionNegocio,
    onMovimientoExitoso,
    onError,
    onLimpiarAlertas
}) {
    const [pestaña, setPestaña] = useState(tipoInicial); // 'ingreso' | 'egreso'
    const [guardando, setGuardando] = useState(false);

    let estaOffline = false;
    try { const ctx = useCaja(); estaOffline = ctx?.estaOffline ?? false; } catch (_) {}

    // Campos de Ingreso de Efectivo
    const [montoIngresoEfectivo, setMontoIngresoEfectivo] = useState('');
    const [motivoIngresoEfectivo, setMotivoIngresoEfectivo] = useState('');

    // Campos de Egreso
    const [montoEgreso, setMontoEgreso] = useState('');
    const [motivoEgreso, setMotivoEgreso] = useState('');
    const [metodoEgreso, setMetodoEgreso] = useState('efectivo');
    const [categoriaEgreso, setCategoriaEgreso] = useState('gasto_operativo');
    const [tipoComprobanteEgreso, setTipoComprobanteEgreso] = useState('recibo');
    const [nroFacturaEgreso, setNroFacturaEgreso] = useState('');
    const [nitProveedorEgreso, setNitProveedorEgreso] = useState('');
    const [nombreProveedorEgreso, setNombreProveedorEgreso] = useState('');
    const [fechaFacturaEgreso, setFechaFacturaEgreso] = useState('');
    const [subcategoriaGasto, setSubcategoriaGasto] = useState('');
    const [cufAutorizacionEgreso, setCufAutorizacionEgreso] = useState('');
    const [codigoControlEgreso, setCodigoControlEgreso] = useState('0');

    useEffect(() => {
        if (tipoInicial) setPestaña(tipoInicial);
    }, [tipoInicial, isOpen]);

    if (!isOpen) return null;

    async function handleRegistrarIngreso(e) {
        e.preventDefault();
        if (typeof onLimpiarAlertas === 'function') onLimpiarAlertas();

        if (estaOffline) {
            onError?.('Sin conexión. Los ingresos de efectivo requieren conexión al servidor.');
            return;
        }

        if (!cajaAbierta) {
            onError?.('No hay turno abierto para registrar ingreso de efectivo.');
            return;
        }

        if (!motivoIngresoEfectivo.trim()) {
            onError?.('Debes ingresar un motivo o justificación para el aporte de sencillo.');
            return;
        }

        try {
            if (bolivianosACentavos(montoIngresoEfectivo) === 0) throw new Error('El ingreso debe ser mayor a 0.');
            setGuardando(true);
            const res = await registrarIngresoEfectivoAction({
                cajaId: cajaAbierta.id,
                monto: montoIngresoEfectivo,
                motivo: `${motivoIngresoEfectivo.trim()} (Entregado/Registrado por: ${usuarioActual?.nombre || 'Cajero'})`
            });

            if (!res.ok) throw new Error(res.error || 'Error al registrar ingreso de efectivo.');

            setMontoIngresoEfectivo('');
            setMotivoIngresoEfectivo('');
            onMovimientoExitoso?.(`Reposición de efectivo #${res.data?.movimientoId} ingresada exitosamente a la caja.`);
            onClose?.();
        } catch (err) {
            onError?.(err.message);
        } finally {
            setGuardando(false);
        }
    }

    async function handleRegistrarEgreso(e) {
        e.preventDefault();
        if (typeof onLimpiarAlertas === 'function') onLimpiarAlertas();

        if (estaOffline) {
            onError?.('Sin conexión. Los egresos requieren conexión al servidor.');
            return;
        }

        if (!cajaAbierta) {
            onError?.('No hay turno abierto para registrar egreso.');
            return;
        }

        if (!motivoEgreso.trim()) {
            onError?.('Debes ingresar un motivo obligatorio para el egreso.');
            return;
        }

        try {
            if (bolivianosACentavos(montoEgreso) === 0) throw new Error('El egreso debe ser mayor a 0.');
            setGuardando(true);
            const res = await registrarEgresoAction({
                cajaId: cajaAbierta.id,
                monto: montoEgreso,
                descripcion: `${motivoEgreso.trim()} (Por: ${usuarioActual?.nombre || 'Cajero'})`,
                metodoPago: usuarioActual?.rol === 'user' ? 'efectivo' : metodoEgreso,
                categoriaContable: categoriaEgreso,
                tipoComprobante: tipoComprobanteEgreso,
                conFactura: tipoComprobanteEgreso === 'factura',
                nroFactura: tipoComprobanteEgreso === 'factura' && nroFacturaEgreso.trim() !== '' ? nroFacturaEgreso.trim() : null,
                cufAutorizacion: tipoComprobanteEgreso === 'factura' && cufAutorizacionEgreso.trim() !== '' ? cufAutorizacionEgreso.trim() : '',
                codigoControl: tipoComprobanteEgreso === 'factura' && codigoControlEgreso.trim() !== '' ? codigoControlEgreso.trim() : '0',
                proveedorNit: tipoComprobanteEgreso === 'factura' && nitProveedorEgreso.trim() !== '' ? nitProveedorEgreso.trim() : null,
                proveedorNombre: nombreProveedorEgreso.trim() !== '' ? nombreProveedorEgreso.trim() : null,
                fechaFactura: tipoComprobanteEgreso === 'factura' ? fechaFacturaEgreso || null : null,
                subcategoriaGasto: subcategoriaGasto.trim() || null
            });

            if (!res.ok) throw new Error(res.error || 'Error al registrar el egreso.');

            setMontoEgreso('');
            setMotivoEgreso('');
            setNroFacturaEgreso('');
            setNitProveedorEgreso('');
            setNombreProveedorEgreso('');
            setCufAutorizacionEgreso('');
            setCodigoControlEgreso('0');
            setTipoComprobanteEgreso('recibo');

            onMovimientoExitoso?.(`Egreso #${res.data?.movimientoId} registrado por ${usuarioActual?.nombre || 'Cajero'}.`);
            onClose?.();
        } catch (err) {
            onError?.(err.message);
        } finally {
            setGuardando(false);
        }
    }

    const contenidoFormulario = (
        <div className="space-y-3">
            {/* Pestañas para alternar entre Ingreso y Egreso */}
            <div className="flex gap-1.5 p-1 bg-slate-100 rounded-lg border border-slate-200">
                <button
                    type="button"
                    onClick={() => { if (typeof onLimpiarAlertas === 'function') onLimpiarAlertas(); setPestaña('ingreso'); }}
                    className={`min-h-11 flex-1 py-1 px-1 text-xs sm:text-sm font-semibold rounded-md transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                        pestaña === 'ingreso'
                            ? 'bg-white shadow-xs text-primary border border-slate-200/80'
                            : 'text-slate-600 hover:text-slate-900'
                    }`}
                >
                    <ArrowDownCircle className="w-4 h-4 text-emerald-600" />
                    <span>Ingreso de Sencillo</span>
                </button>
                <button
                    type="button"
                    onClick={() => { if (typeof onLimpiarAlertas === 'function') onLimpiarAlertas(); setPestaña('egreso'); }}
                    className={`min-h-11 flex-1 py-1 px-1 text-xs sm:text-sm font-semibold rounded-md transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                        pestaña === 'egreso'
                            ? 'bg-white shadow-xs text-primary border border-slate-200/80'
                            : 'text-slate-600 hover:text-slate-900'
                    }`}
                >
                    <ArrowUpCircle className="w-4 h-4 text-rose-600" />
                    <span>Salida / Egreso</span>
                </button>
            </div>

            {pestaña === 'ingreso' ? (
                <div className="space-y-3">
                    <p className="rounded-lg bg-teal-50 p-2.5 text-sm text-teal-950">
                        El sencillo aumenta el efectivo esperado en caja y queda separado de las ventas.
                    </p>
                    <form onSubmit={handleRegistrarIngreso} className="space-y-3 text-slate-800">
                        <label className="flex min-w-0 flex-col gap-1 text-sm font-medium text-slate-700">
                            <span className="flex items-center gap-1.5">
                                <Banknote className="w-4 h-4 text-emerald-600" />
                                <span>Monto en Efectivo que Entra al Cajón (Bs):</span>
                            </span>
                            <input
                                type="number"
                                step="0.01"
                                min="0.01"
                                required
                                placeholder="Ej. 200.00"
                                value={montoIngresoEfectivo}
                                onChange={(e) => setMontoIngresoEfectivo(e.target.value)}
                                className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-base font-bold text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-emerald-300"
                            />
                        </label>
                        <label className="flex min-w-0 flex-col gap-1 text-sm font-medium text-slate-700">
                            <span>Motivo Obligatorio (Justificación):</span>
                            <input
                                type="text"
                                required
                                placeholder="Ej. Aporte del director para sencillo, cambio de billetes grandes..."
                                value={motivoIngresoEfectivo}
                                onChange={(e) => setMotivoIngresoEfectivo(e.target.value)}
                                className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-sky-400"
                            />
                        </label>
                        <div className="acciones-ventana">
                            {isModal && onClose && (
                                <button
                                    type="button"
                                    onClick={onClose}
                                    className="px-4 py-2 text-sm font-semibold rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors cursor-pointer"
                                >
                                    Cancelar
                                </button>
                            )}
                            <button
                                type="submit"
                                disabled={guardando}
                                className="px-5 py-2 text-sm font-bold rounded-lg bg-primary hover:bg-teal-800 active:bg-teal-900 text-white shadow-xs transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                            >
                                {guardando ? 'Guardando...' : 'Confirmar Entrada de Efectivo'}
                            </button>
                        </div>
                    </form>
                </div>
            ) : (
                <div className="space-y-3">
                    <p className="rounded-lg bg-amber-50 p-2.5 text-sm text-amber-950">
                        Registra solo gastos autorizados y guarda el comprobante en el cajón.
                    </p>
                    <form onSubmit={handleRegistrarEgreso} className="space-y-3 text-slate-800">
                        <label className="flex min-w-0 flex-col gap-1 text-sm font-medium text-slate-700">
                            <span className="flex items-center gap-1.5">
                                <Banknote className="w-4 h-4 text-rose-600" />
                                <span>Monto que sale de Caja (Bs):</span>
                            </span>
                            <input
                                type="number"
                                step="0.01"
                                min="0.01"
                                required
                                placeholder="0.00"
                                value={montoEgreso}
                                onChange={(e) => setMontoEgreso(e.target.value)}
                                className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-base font-bold text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-sky-400"
                            />
                        </label>

                        {usuarioActual?.rol === 'user' ? (
                            <div className="text-xs text-slate-700 bg-slate-100 border border-slate-200 px-3 py-2 rounded-lg">
                                Modalidad: <strong>Efectivo Físico del Cajón</strong>
                            </div>
                        ) : (
                            <label className="flex min-w-0 flex-col gap-1 text-sm font-medium text-slate-700">
                                <span>Método de Salida:</span>
                                <select
                                    value={metodoEgreso}
                                    onChange={(e) => setMetodoEgreso(e.target.value)}
                                    className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-sky-400"
                                >
                                    <option value="efectivo">Efectivo del Cajón</option>
                                    <option value="qr">Transferencia / QR (Solo Admin)</option>
                                </select>
                            </label>
                        )}

                        <label className="flex min-w-0 flex-col gap-1 text-sm font-medium text-slate-700">
                            <span>Categoría Contable de la Salida:</span>
                            <select
                                value={categoriaEgreso}
                                onChange={(e) => setCategoriaEgreso(e.target.value)}
                                className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-sky-400"
                            >
                                <option value="gasto_operativo">Gasto operativo menor</option>
                                <option value="compra_insumo">Compra urgente</option>
                                <option value="pago_proveedor">Pago a proveedor</option>
                                <option value="retiro_dueno">Retiro de dueño o socio</option>
                                <option value="otro">Otro egreso autorizado</option>
                            </select>
                        </label>

                        {(Number(configuracionNegocio?.usa_respaldo_compras_egresos ?? 1) === 1 &&
                            Number(usuarioActual?.puede_registrar_respaldo_fiscal ?? 1) === 1 &&
                            Number(cajaAbierta?.habilita_respaldo_fiscal ?? 1) === 1) && (
                            <div className="grid min-w-0 gap-2 rounded-xl bg-slate-50 p-2.5 sm:grid-cols-2 sm:items-end">
                                <label className="col-span-full flex min-w-0 flex-col gap-1 text-sm font-medium text-slate-700">
                                    <span className="flex items-center gap-1.5">
                                        <Receipt className="w-3.5 h-3.5 text-slate-600" />
                                        <span>Tipo de Respaldo Contable:</span>
                                    </span>
                                    <select
                                        value={tipoComprobanteEgreso}
                                        onChange={(e) => setTipoComprobanteEgreso(e.target.value)}
                                        className="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-sky-400"
                                    >
                                        <option value="recibo">Recibo o nota interna</option>
                                        <option value="factura">Factura con crédito IVA</option>
                                        <option value="sin_respaldo">Sin comprobante físico</option>
                                    </select>
                                </label>
                                <input
                                    type="text"
                                    aria-label="Nombre del Proveedor / Comercio (Opcional)"
                                    placeholder="Proveedor (opcional)"
                                    value={nombreProveedorEgreso}
                                    onChange={(e) => setNombreProveedorEgreso(e.target.value)}
                                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-sky-400"
                                />
                                {tipoComprobanteEgreso === 'factura' && (
                                    <div className="col-span-full space-y-2 pt-1">
                                        <input type="date" value={fechaFacturaEgreso} onChange={(e) => setFechaFacturaEgreso(e.target.value)} aria-label="Fecha real de la factura" className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs" />
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                            <input
                                                type="text"
                                                required
                                                placeholder="NIT del Proveedor"
                                                value={nitProveedorEgreso}
                                                onChange={(e) => setNitProveedorEgreso(e.target.value)}
                                                className="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-sky-400"
                                            />
                                            <input
                                                type="text"
                                                required
                                                placeholder="N° de Factura"
                                                value={nroFacturaEgreso}
                                                onChange={(e) => setNroFacturaEgreso(e.target.value)}
                                                className="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-sky-400"
                                            />
                                        </div>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                            <input
                                                type="text"
                                                placeholder="N° Autorización / CUF (Opcional)"
                                                value={cufAutorizacionEgreso}
                                                onChange={(e) => setCufAutorizacionEgreso(e.target.value)}
                                                className="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-sky-400"
                                            />
                                            <input
                                                type="text"
                                                placeholder="Código de Control (Opcional, def: 0)"
                                                value={codigoControlEgreso}
                                                onChange={(e) => setCodigoControlEgreso(e.target.value)}
                                                className="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-sky-400"
                                            />
                                        </div>
                                    </div>
                                )}
                                {categoriaEgreso === 'gasto_operativo' && <input type="text" value={subcategoriaGasto} onChange={(e) => setSubcategoriaGasto(e.target.value)} aria-label="Subcategoría del gasto" placeholder="Subcategoría del gasto" className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs" />}
                            </div>
                        )}

                        <label className="flex min-w-0 flex-col gap-1 text-sm font-medium text-slate-700">
                            <span>Motivo Obligatorio:</span>
                            <input
                                type="text"
                                required
                                placeholder="Ej. Compra de hielo, botellón de agua, bolsas..."
                                value={motivoEgreso}
                                onChange={(e) => setMotivoEgreso(e.target.value)}
                                className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-sky-400"
                            />
                        </label>

                        <div className="acciones-ventana">
                            {isModal && onClose && (
                                <button
                                    type="button"
                                    onClick={onClose}
                                    className="px-4 py-2 text-sm font-semibold rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors cursor-pointer"
                                >
                                    Cancelar
                                </button>
                            )}
                            <button
                                type="submit"
                                disabled={guardando}
                                className="px-5 py-2 text-sm font-bold rounded-lg bg-slate-900 hover:bg-slate-800 active:bg-black text-white shadow-xs transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                            >
                                {guardando ? 'Guardando...' : 'Confirmar Salida de Efectivo'}
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </div>
    );

    if (isModal) {
        return (
            <div className="fondo-ventana">
                <div role="dialog" aria-modal="true" aria-labelledby="titulo-efectivo" className="ventana max-w-xl">
                    <div className="flex items-center justify-between gap-2 border-b border-slate-200">
                        <div>
                            <h3 id="titulo-efectivo" className="flex items-center gap-2 text-base font-semibold sm:text-lg">
                                {pestaña === 'ingreso' ? (
                                    <ArrowDownCircle className="w-5 h-5 text-emerald-600" />
                                ) : (
                                    <ArrowUpCircle className="w-5 h-5 text-rose-600" />
                                )}
                                <span>{pestaña === 'ingreso' ? 'Ingresar Efectivo / Sencillo' : 'Registrar Egreso de Caja'}</span>
                            </h3>
                            <div className="text-xs text-slate-500 mt-0.5">
                                Turno #{cajaAbierta?.id} • {cajaAbierta?.caja_fisica_nombre || 'Principal'}
                            </div>
                        </div>
                        {onClose && (
                            <button
                                type="button"
                                onClick={onClose}
                                className="text-slate-400 hover:text-slate-600 hover:bg-slate-200/60 rounded-md p-1.5 transition-colors cursor-pointer"
                                aria-label="Cerrar modal"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        )}
                    </div>
                    <div className="cuerpo-ventana">
                        {contenidoFormulario}
                    </div>
                </div>
            </div>
        );
    }

    return (
        <section className="mx-auto w-full max-w-lg rounded-xl border bg-white p-4 sm:p-6">
            <h2 className="text-lg font-bold text-slate-900 mb-4 flex items-center gap-2">
                {pestaña === 'ingreso' ? (
                    <ArrowDownCircle className="w-5 h-5 text-emerald-600" />
                ) : (
                    <ArrowUpCircle className="w-5 h-5 text-rose-600" />
                )}
                <span>{pestaña === 'ingreso' ? 'Ingresar Efectivo / Sencillo' : 'Registrar Egreso de Caja'}</span>
            </h2>
            {contenidoFormulario}
        </section>
    );
}
