'use client';

import { useState, useRef, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { 
    Download, 
    Calendar, 
    X, 
    Info, 
    FileSpreadsheet, 
    FileText, 
    FileDown,
    Landmark,
    Loader2,
    CheckCircle2,
    AlertCircle
} from 'lucide-react';
import { exportarReportePDF } from '../exportarPDF';
import MargenObjetivo, { useMargenObjetivo } from './MargenObjetivo';

export default function TabExportacion({
    datos,
    adminAutenticado,
    turnoAuditadoId,
    setTurnoAuditadoId,
    cargarTodo,
    setMensaje
}) {
    // Filtros de Exportación
    const [filtroExportDesde, setFiltroExportDesde] = useState('');
    const [filtroExportHasta, setFiltroExportHasta] = useState('');
    const [filtroExportUsuarioId, setFiltroExportUsuarioId] = useState('');
    const [filtroExportCajaFisicaId, setFiltroExportCajaFisicaId] = useState('');
    const [mesPaquete, setMesPaquete] = useState('');
    const margen = useMargenObjetivo();
    const [archivoProveedor, setArchivoProveedor] = useState(null);

    // Estado de Carga y Toast de Notificación
    const [cargandoFormato, setCargandoFormato] = useState(null);
    const [toast, setToast] = useState(null);
    const [pendientesRCV, setPendientesRCV] = useState([]);
    const timerToastRef = useRef(null);

    const mostrarToast = (mensaje, tipo = 'exito') => {
        if (timerToastRef.current) clearTimeout(timerToastRef.current);
        setToast({ mensaje, tipo });
        setMensaje?.(mensaje);
        timerToastRef.current = setTimeout(() => {
            setToast(null);
        }, 4500);
    };

    useEffect(() => {
        return () => {
            if (timerToastRef.current) clearTimeout(timerToastRef.current);
        };
    }, []);

    function urlReporte(formato) {
        const params = new URLSearchParams();
        params.set('formato', formato);
        if (formato === 'xlsx') {
            if (margen === null) return undefined;
            params.set('margen', String(margen));
        }
        if (filtroExportDesde) params.set('desde', filtroExportDesde);
        if (filtroExportHasta) params.set('hasta', filtroExportHasta);
        if (filtroExportUsuarioId) params.set('usuarioId', filtroExportUsuarioId);
        if (filtroExportCajaFisicaId) params.set('cajaFisicaId', filtroExportCajaFisicaId);
        return `/api/reportes?${params.toString()}`;
    }

    const handleDescargarRCV = async (formato, extension) => {
        try {
            setCargandoFormato(formato);
            setPendientesRCV([]);
            const res = await fetch(urlReporte(formato));
            if (!res.ok) {
                const errData = await res.json().catch(() => ({}));
                setPendientesRCV(errData.pendientes || []);
                throw new Error(errData.error || 'Error al generar el archivo');
            }

            const blob = await res.blob();
            const disposition = res.headers.get('Content-Disposition');
            let nombreArchivo = `rcv_compras_${filtroExportDesde || 'inicio'}_a_${filtroExportHasta || 'hoy'}.${extension}`;
            if (disposition && disposition.includes('filename=')) {
                const match = disposition.match(/filename="?([^";]+)"?/);
                if (match && match[1]) nombreArchivo = match[1];
            }

            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = nombreArchivo;
            document.body.appendChild(a);
            a.click();
            a.remove();
            window.URL.revokeObjectURL(url);

            mostrarToast(`Descarga exitosa: ${nombreArchivo}`, 'exito');
        } catch (err) {
            console.error('Error al descargar RCV:', err);
            mostrarToast(err.message || 'Error al descargar el archivo', 'error');
        } finally {
            setCargandoFormato(null);
        }
    };

    const handlePaqueteMensual = async () => {
        if (!mesPaquete) { mostrarToast('Seleccione el mes del paquete', 'error'); return; }
        try {
            setCargandoFormato('paquete_mensual');
            const url = `/api/reportes?formato=paquete_mensual&mes=${encodeURIComponent(mesPaquete)}&margen=${margen}`;
            const res = archivoProveedor
                ? await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/csv; charset=utf-8' }, body: await archivoProveedor.text() })
                : await fetch(url);
            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error(data.error || 'No se pudo generar el paquete');
            }
            const blob = await res.blob();
            const descarga = window.URL.createObjectURL(blob);
            const enlace = document.createElement('a');
            enlace.href = descarga;
            enlace.download = `paquete_mensual_${mesPaquete}.xlsx`;
            document.body.appendChild(enlace);
            enlace.click(); enlace.remove(); window.URL.revokeObjectURL(descarga);
            mostrarToast('Paquete mensual descargado');
        } catch (error) {
            mostrarToast(error.message, 'error');
        } finally { setCargandoFormato(null); }
    };

    const configActual = datos?.configuracionNegocio || {};
    const est = datos?.estadisticas;

    return (
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 sm:gap-4">
            {/* Encabezado de la Sección */}
            <section className="bg-white p-3 sm:p-5 rounded-xl border border-slate-200 shadow-sm">
                <h2 className="text-xl font-bold text-slate-900 m-0 mb-1.5 flex items-center gap-2">
                    <Download className="w-5 h-5 text-slate-700" />
                    <span>Centro de Exportación de Reportes</span>
                </h2>
                <p className="text-slate-600 text-sm m-0">
                    Filtra el Excel y el CSV por fecha, operador y estación. Para el PDF, elige un turno.
                </p>
            </section>

            {/* Filtros de Exportación */}
            <section className="flex flex-wrap items-center gap-4 rounded-lg border border-slate-200 bg-white p-4">
                <MargenObjetivo />
                <p className="min-w-0 flex-1 basis-64 text-sm text-slate-600">
                    Ambos Excel calculan los precios sugeridos con el margen del simulador y las ventas reales del mes.
                </p>
            </section>
            <section className="bg-slate-50 p-3 sm:p-5 rounded-xl border border-slate-200 shadow-sm">
                <div className="flex justify-between items-center mb-3.5 flex-wrap gap-2">
                    <h3 className="m-0 text-sm font-bold text-slate-900 flex items-center gap-1.5">
                        <Calendar className="w-4 h-4 text-slate-600" />
                        <span>Filtros de Exportación (Excel y CSV)</span>
                    </h3>
                    {(filtroExportDesde || filtroExportHasta || filtroExportUsuarioId || filtroExportCajaFisicaId) && (
                        <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => {
                                setFiltroExportDesde('');
                                setFiltroExportHasta('');
                                setFiltroExportUsuarioId('');
                                setFiltroExportCajaFisicaId('');
                            }}
                            className="h-7 text-xs font-semibold gap-1"
                        >
                            <X className="w-3.5 h-3.5" />
                            <span>Limpiar Filtros</span>
                        </Button>
                    )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div>
                        <label className="block text-xs text-slate-600 font-bold mb-1">
                            Fecha Desde:
                        </label>
                        <Input
                            type="date"
                            title="Fecha desde"
                            value={filtroExportDesde}
                            onChange={(e) => setFiltroExportDesde(e.target.value)}
                            className="h-9 bg-white text-sm"
                        />
                    </div>
                    <div>
                        <label className="block text-xs text-slate-600 font-bold mb-1">
                            Fecha Hasta:
                        </label>
                        <Input
                            type="date"
                            title="Fecha hasta"
                            value={filtroExportHasta}
                            onChange={(e) => setFiltroExportHasta(e.target.value)}
                            className="h-9 bg-white text-sm"
                        />
                    </div>
                    <div>
                        <label className="block text-xs text-slate-600 font-bold mb-1">
                            Operador / Cajero:
                        </label>
                        <select
                            title="Filtrar por operador"
                            value={filtroExportUsuarioId}
                            onChange={(e) => setFiltroExportUsuarioId(e.target.value)}
                            className="w-full h-9 rounded-md border border-slate-300 bg-white px-3 py-1 text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-slate-950"
                        >
                            <option value="">Todos los operadores</option>
                            {(datos?.usuarios || []).map((u) => (
                                <option key={u.id} value={u.id}>{u.nombre}</option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className="block text-xs text-slate-600 font-bold mb-1">
                            Estación Física de Caja:
                        </label>
                        <select
                            title="Filtrar por estación física"
                            value={filtroExportCajaFisicaId}
                            onChange={(e) => setFiltroExportCajaFisicaId(e.target.value)}
                            className="w-full h-9 rounded-md border border-slate-300 bg-white px-3 py-1 text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-slate-950"
                        >
                            <option value="">Todas las estaciones</option>
                            {(datos?.cajasFisicas || []).map((cf) => (
                                <option key={cf.id} value={cf.id}>{cf.nombre}</option>
                            ))}
                        </select>
                    </div>
                </div>
                {(filtroExportDesde || filtroExportHasta || filtroExportUsuarioId || filtroExportCajaFisicaId) && (
                    <div className="mt-3 text-xs text-sky-800 bg-sky-50 border border-sky-200 px-3 py-2 rounded-md flex items-center flex-wrap gap-2">
                        <Info className="w-4 h-4 text-sky-700 shrink-0" />
                        <span className="font-semibold">Filtro activo:</span>
                        <span>{[
                            filtroExportDesde ? `Desde: ${filtroExportDesde}` : '',
                            filtroExportHasta ? `Hasta: ${filtroExportHasta}` : '',
                            filtroExportUsuarioId ? `Operador: ${(datos?.usuarios || []).find(u => Number(u.id) === Number(filtroExportUsuarioId))?.nombre || filtroExportUsuarioId}` : '',
                            filtroExportCajaFisicaId ? `Estación: ${(datos?.cajasFisicas || []).find(cf => Number(cf.id) === Number(filtroExportCajaFisicaId))?.nombre || filtroExportCajaFisicaId}` : ''
                        ].filter(Boolean).join(' | ')}</span>
                    </div>
                )}
            </section>

            {/* Las 3 Opciones de Formato */}
            <div className="grid grid-cols-1 gap-3 items-start lg:grid-cols-3 lg:gap-4">
                {/* Formato 1: Excel Contable (.xlsx) */}
                <section className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3 sm:p-5">
                    <div>
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                            <h3 className="m-0 text-emerald-800 font-bold text-lg flex items-center gap-2">
                                <FileSpreadsheet className="w-5 h-5 text-emerald-600" />
                                <span>Excel Contable (.xlsx)</span>
                            </h3>
                            <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100 border border-emerald-300 font-bold">
                                10 hojas base
                            </Badge>
                        </div>
                        <p className="text-slate-600 text-xs leading-relaxed">
                            Ventas, inventario y resultados del negocio.
                        </p>
                        <details className="mt-1 text-sm">
                            <summary className="cursor-pointer py-2 font-medium text-primary">Qué incluye el Excel</summary>
                            <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed text-slate-600">
                                <li>Movimientos y arqueos de caja auditados.</li>
                                <li>Detalle Ventas (CMV) con prorrateo exacto de descuentos.</li>
                                <li>Rentabilidad neta por producto y compras/mermas.</li>
                                <li>Inventario valorizado y Kardex cronológico de insumos.</li>
                                <li>Historial de anulaciones y resumen contable.</li>
                                <li>Pendientes Fiscales con los campos por completar.</li>
                                <li>Con servicios activos se añaden Servicios y Costos por producto. En meses parciales o al filtrar por operador o estación, los servicios se muestran solo como referencia.</li>
                            </ul>
                        </details>
                    </div>
                    <a
                        aria-disabled={margen === null}
                        href={urlReporte('xlsx')}
                        className="h-auto min-h-11 w-full max-w-full whitespace-normal text-center py-2.5 px-4 rounded-xl bg-primary hover:bg-teal-800 text-white font-semibold text-sm shadow transition-colors flex items-center justify-center gap-2"
                    >
                        <FileSpreadsheet className="w-4 h-4" />
                        <span>Descargar Excel Contable (.xlsx)</span>
                    </a>
                </section>

                {/* Formato 2: PDF de Auditoría de Turno */}
                <section className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3 sm:p-5">
                    <div>
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                            <h3 className="m-0 text-red-800 font-bold text-lg flex items-center gap-2">
                                <FileText className="w-5 h-5 text-red-600" />
                                <span>PDF de Auditoría de Turno</span>
                            </h3>
                            <Badge variant="destructive" className="bg-red-100 text-red-800 hover:bg-red-100 border border-red-300 font-bold">
                                Turno #{datos?.cajaAuditada?.id || '—'}
                            </Badge>
                        </div>
                        <p className="text-slate-600 text-xs leading-relaxed">
                            Cierre del turno y liquidación tributaria.
                        </p>
                        <details className="mt-1 text-sm">
                            <summary className="cursor-pointer py-2 font-medium text-primary">Qué incluye el PDF</summary>
                            <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed text-slate-600">
                                <li>Resumen ejecutivo y liquidación fiscal (IVA / IT).</li>
                                <li>Conciliación separada de efectivo vs. QR y arqueo ciego.</li>
                                <li>Ventas netas de descuentos y rentabilidad por producto.</li>
                                <li>Bitácora de movimientos y ventas anuladas.</li>
                            </ul>
                        </details>
                        <div className="mb-2">
                            <label htmlFor="exportar-turno" className="block text-xs text-slate-600 font-bold mb-1">
                                Turno para la auditoría
                            </label>
                            <select
                                id="exportar-turno"
                                value={datos?.cajaAuditada?.id || ''}
                                onChange={async (e) => {
                                    const nuevoId = e.target.value;
                                    if (nuevoId) {
                                        setTurnoAuditadoId?.(nuevoId);
                                        await cargarTodo?.(nuevoId);
                                    }
                                }}
                                className="w-full h-8 rounded-md border border-slate-300 bg-white px-2 py-0.5 text-xs shadow-sm focus:outline-none"
                            >
                                {(datos?.historialCajas || []).map((c) => (
                                    <option key={c.id} value={c.id}>
                                        Turno #{c.id} — {c.cajero_nombre} ({c.caja_fisica_nombre || 'Caja Principal'}) [{c.estado}]
                                    </option>
                                ))}
                            </select>
                        </div>
                    </div>
                    <Button
                        type="button"
                        onClick={() =>
                            exportarReportePDF({
                                nombreNegocio: configActual.nombre_negocio,
                                configuracionNegocio: configActual,
                                usuarioGenerador: adminAutenticado?.nombre,
                                cajaAuditada: datos?.cajaAuditada,
                                estadisticas: est,
                                movimientos: datos?.movimientos,
                                desglosePagos: datos?.desglosePagos
                            })
                        }
                        className="h-auto min-h-11 w-full max-w-full whitespace-normal rounded-xl bg-primary hover:bg-teal-800 text-white font-semibold text-sm py-2.5 shadow flex items-center justify-center gap-2"
                    >
                        <FileText className="w-4 h-4" />
                        <span>Descargar PDF (Turno #{datos?.cajaAuditada?.id || '—'})</span>
                    </Button>
                </section>

                {/* Formato 3: CSV Contable */}
                <section className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3 sm:p-5">
                    <div>
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                            <h3 className="m-0 text-sky-800 font-bold text-lg flex items-center gap-2">
                                <FileDown className="w-5 h-5 text-sky-600" />
                                <span>CSV Contable</span>
                            </h3>
                            <Badge variant="outline" className="bg-sky-50 text-sky-800 border-sky-300 font-bold">
                                Texto Plano UTF-8
                            </Badge>
                        </div>
                        <p className="text-slate-600 text-xs leading-relaxed">
                            Movimientos con encabezados y campos separados por punto y coma.
                        </p>
                        <details className="mt-1 text-sm">
                            <summary className="cursor-pointer py-2 font-medium text-primary">Qué incluye el CSV</summary>
                            <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed text-slate-600">
                                <li>Compatible con cualquier hoja de cálculo o sistema contable.</li>
                                <li>Ideal para importar a bases de datos o pipelines externos.</li>
                                <li>Incluye desglose por tipo, monto, método de pago y cajero.</li>
                                <li>Aplica los filtros de fecha, operador y estación física.</li>
                            </ul>
                        </details>
                    </div>
                    <a
                        href={urlReporte('csv')}
                        className="h-auto min-h-11 w-full max-w-full whitespace-normal text-center py-2.5 px-4 rounded-xl bg-primary hover:bg-teal-800 text-white font-semibold text-sm shadow transition-colors flex items-center justify-center gap-2"
                    >
                        <FileDown className="w-4 h-4" />
                        <span>Descargar CSV Contable</span>
                    </a>
                    <a
                        href={urlReporte('csv_meta')}
                        className="text-center text-sm text-sky-700 underline"
                    >Descargar metadatos del CSV (.json)</a>
                </section>
            </div>

            {/* Sección de Reportes Fiscales / Tributarios (RCV SIAT) */}
            <section className="bg-white p-3 sm:p-5 rounded-xl border border-slate-200 shadow-sm flex flex-col gap-3">
                <h3 className="font-bold text-lg text-slate-900">Paquete mensual para el contador</h3>
                <p className="text-sm text-slate-600">Incluye ventas, pagos, egresos, servicios del mes, compras válidas, arqueos, anulaciones y pendientes. Puede añadir el CSV del proveedor para cotejar CUF, número, importe, estado e identificación del comprador.</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="text-sm">Mes
                        <Input type="month" value={mesPaquete} onChange={(e) => setMesPaquete(e.target.value)} />
                    </label>
                    <label className="text-sm">Reporte del proveedor (CSV opcional)
                        <Input type="file" accept=".csv,text/csv" onChange={(e) => setArchivoProveedor(e.target.files?.[0] || null)} />
                    </label>
                </div>
                <p className="text-xs text-slate-500">Columnas requeridas: CUF, Número Factura, Importe, Estado, Tipo Documento y NIT CI. Para excepciones, agregue Excepción Validada.</p>
                <Button type="button" className="h-auto min-h-11 max-w-full whitespace-normal" disabled={cargandoFormato !== null || margen === null} onClick={handlePaqueteMensual}>
                    {cargandoFormato === 'paquete_mensual' ? 'Generando paquete...' : 'Descargar paquete mensual (.xlsx)'}
                </Button>
            </section>

            <section className="bg-white p-3 sm:p-5 rounded-xl border border-slate-200 shadow-sm border-t-4 border-t-indigo-600 flex flex-col gap-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100">
                    <div>
                        <div className="flex items-center gap-2">
                            <Landmark className="w-5 h-5 text-indigo-600" />
                            <h3 className="m-0 text-slate-900 font-bold text-lg">
                                Registro de Compras y Ventas (RCV - SIAT Bolivia)
                            </h3>
                        </div>
                        <p className="text-slate-600 text-xs mt-1.5 m-0 leading-relaxed">
                            Archivos normalizados con las 22 columnas normativas para importación masiva directa en la plataforma SIAT del SIN.
                        </p>
                    </div>
                    <Badge className="bg-indigo-50 text-indigo-700 hover:bg-indigo-50 border border-indigo-200 font-bold text-xs self-start sm:self-auto shrink-0">
                        Normativa RND SIAT
                    </Badge>
                </div>

                {pendientesRCV.length > 0 && (
                    <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
                        <strong>Facturas pendientes de completar antes de exportar:</strong>
                        <ul className="mt-2 list-disc pl-5">
                            {pendientesRCV.map((p) => <li key={p.id}>{p.id}: {p.campos.join(', ')}</li>)}
                        </ul>
                    </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {/* Botón 1: Descargar RCV Compras (.txt SIAT) */}
                    <div className="flex min-w-0 flex-col justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:p-4">
                        <div>
                            <div className="flex items-center gap-2 font-bold text-slate-800 text-sm mb-1">
                                <FileText className="w-4 h-4 text-indigo-600" />
                                <span>Formato Texto Plano (.txt)</span>
                            </div>
                            <p className="text-slate-500 text-xs m-0 leading-relaxed">
                                Archivo delimitado por plecas (|) listo para la importación masiva directa en el módulo RCV de la plataforma SIAT en Línea.
                            </p>
                        </div>
                        <Button
                            type="button"
                            disabled={cargandoFormato !== null}
                            onClick={() => handleDescargarRCV('rcv_compras_txt', 'txt')}
                            className="h-auto min-h-11 w-full max-w-full whitespace-normal bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-sm py-2.5 shadow flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                        >
                            {cargandoFormato === 'rcv_compras_txt' ? (
                                <>
                                    <Loader2 className="w-4 h-4 animate-spin" />
                                    <span>Generando .txt SIAT...</span>
                                </>
                            ) : (
                                <>
                                    <Download className="w-4 h-4" />
                                    <span>Descargar RCV Compras (.txt SIAT)</span>
                                </>
                            )}
                        </Button>
                    </div>

                    {/* Botón 2: Descargar RCV Compras (.xlsx) */}
                    <div className="flex min-w-0 flex-col justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:p-4">
                        <div>
                            <div className="flex items-center gap-2 font-bold text-slate-800 text-sm mb-1">
                                <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                                <span>Planilla de Verificación (.xlsx)</span>
                            </div>
                            <p className="text-slate-500 text-xs m-0 leading-relaxed">
                                Planilla Excel con las 22 columnas fiscales normadas por el SIN, cabeceras estructuradas y totales para auditoría contable.
                            </p>
                        </div>
                        <Button
                            type="button"
                            disabled={cargandoFormato !== null}
                            onClick={() => handleDescargarRCV('rcv_compras_xlsx', 'xlsx')}
                            className="h-auto min-h-11 w-full max-w-full whitespace-normal rounded-xl bg-primary hover:bg-teal-800 text-white font-semibold text-sm py-2.5 shadow flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                        >
                            {cargandoFormato === 'rcv_compras_xlsx' ? (
                                <>
                                    <Loader2 className="w-4 h-4 animate-spin" />
                                    <span>Generando .xlsx...</span>
                                </>
                            ) : (
                                <>
                                    <FileSpreadsheet className="w-4 h-4" />
                                    <span>Descargar RCV Compras (.xlsx)</span>
                                </>
                            )}
                        </Button>
                    </div>
                </div>
            </section>

            {/* Toast Flotante de Notificación */}
            {toast && (
                <div
                    role="alert"
                    className={`fixed bottom-4 right-4 max-w-[calc(100vw-2rem)] z-50 flex items-center gap-3 px-4 py-3 rounded-lg shadow-xl border text-sm transition-all duration-300 ${
                        toast.tipo === 'error'
                            ? 'bg-rose-50 border-rose-200 text-rose-800'
                            : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    }`}
                >
                    {toast.tipo === 'error' ? (
                        <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
                    ) : (
                        <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                    )}
                    <span className="font-semibold">{toast.mensaje}</span>
                    <button
                        type="button"
                        onClick={() => setToast(null)}
                        className="text-slate-400 hover:text-slate-600 ml-2 p-0.5 rounded cursor-pointer"
                        title="Cerrar notificación"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>
            )}
        </div>
    );
}
