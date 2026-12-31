'use client';

import FilaAdaptable from './FilaAdaptable';
import AccionFila from '@/components/AccionFila';
import { useEffect, useRef, useState } from 'react';
import { TIPOS_KARDEX } from '../../../lib/kardex';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { 
    Layers, 
    X, 
    ShieldCheck, 
    CheckCircle2, 
    AlertTriangle, 
    AlertCircle, 
    ChevronUp,
    Clock,
    ChevronLeft,
    ChevronRight,
    QrCode
} from 'lucide-react';
import {
    crearInsumoAction,
    comprarInsumoAction,
    mermaInsumoAction,
    ajustarStockPorConteoAction,
    consultarKardexAction,
    verificarIntegridadKardexAction
} from '../../../server/actions/inventario.actions';
import { OPCIONES_UNIDADES_MEDIDA } from './TabCatalogo';
import FormularioEditarInsumo from './FormularioEditarInsumo';
import FormularioEliminarInsumo from './FormularioEliminarInsumo';
import FormularioCorregirCompra from './FormularioCorregirCompra';
import Adjuntos from './Adjuntos';
import Ordenes from './Ordenes';
import EncabezadoDesplegable from './EncabezadoDesplegable';
import Precios from './Precios';
import Intermedios, { VerElaboracion } from './Intermedios';

const empaqueInicial = { modo: 'base', presentacionId: '', nombre: '', factor: '', envases: '', cantidadBaseReal: '' };

const diaLocal = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/La_Paz' });
const fechaStock = ins => (ins.fechaVencimiento || ins.fecha_vencimiento || '').slice(0, 10);
const critico = ins => ins.estadoAlerta?.startsWith('CRÍTICO');
const reponer = ins => ins.estadoAlerta?.startsWith('COMPRAR AHORA');

const filtrosIniciales = { tipo: '', insumoId: '', desde: '', hasta: '' };

function useHistorialKardex(inicial, visible) {
    const [consulta, setConsulta] = useState({ filtros: filtrosIniciales, cursores: [] });
    const [respuesta, setRespuesta] = useState(null);
    const { filtros, cursores } = consulta;
    const primeraSinFiltros = !cursores.length && !Object.values(filtros).some(Boolean);
    const intervaloInvalido = filtros.desde && filtros.hasta && filtros.desde > filtros.hasta;

    useEffect(() => {
        if (!visible || primeraSinFiltros || intervaloInvalido) return;
        let vigente = true;
        async function buscar() {
            try {
                const res = await consultarKardexAction({ ...consulta.filtros, antesDeId: consulta.cursores.at(-1) });
                if (vigente) setRespuesta({ consulta, inicial, ...res });
            } catch {
                if (vigente) setRespuesta({ consulta, inicial, error: 'No se pudo cargar el historial.' });
            }
        }
        buscar();
        return () => { vigente = false; };
    }, [visible, primeraSinFiltros, intervaloInvalido, consulta, inicial]);

    // Una recarga de inventario invalida también la página filtrada.
    const actual = respuesta?.consulta === consulta && respuesta.inicial === inicial ? respuesta : null;
    const pagina = primeraSinFiltros ? inicial : actual?.data;
    const filas = pagina?.kardexInsumos ?? [];
    const error = intervaloInvalido ? 'La fecha inicial debe ser anterior o igual a la final.' : actual?.error;
    return {
        filtros, filas, error, cargando: !error && !pagina,
        numero: cursores.length + 1, hayMas: pagina?.hayMas,
        filtrar: cambio => setConsulta({ filtros: { ...filtros, ...cambio }, cursores: [] }),
        anterior: () => setConsulta({ filtros, cursores: cursores.slice(0, -1) }),
        siguiente: () => setConsulta({ filtros, cursores: [...cursores, filas.at(-1).id] }),
        reintentar: intervaloInvalido ? null : () => setConsulta({ ...consulta })
    };
}

function cantidadBaseVista(base, empaque, presentaciones) {
    if (empaque.modo === 'base') return Number(base);
    const seleccionada = presentaciones.find((p) => String(p.id) === String(empaque.presentacionId));
    const factor = empaque.modo === 'nueva' ? Number(empaque.factor) : Number(seleccionada?.cantidad_base);
    const envases = Number(empaque.envases);
    if (!Number.isSafeInteger(envases) || envases <= 0 || !Number.isFinite(factor) || factor <= 0) return NaN;
    return empaque.cantidadBaseReal !== '' ? Number(empaque.cantidadBaseReal) : Number((envases * factor).toFixed(4));
}

function datosPresentacion(empaque) {
    if (empaque.modo === 'base') return null;
    return {
        presentacionId: empaque.modo === 'existente' ? empaque.presentacionId : null,
        nuevaPresentacion: empaque.modo === 'nueva' ? { nombre: empaque.nombre, cantidadBase: empaque.factor } : null,
        cantidadPresentaciones: empaque.envases,
        cantidadBaseReal: empaque.cantidadBaseReal
    };
}

function empaqueValido(empaque) {
    if (empaque.modo === 'base') return true;
    if (!Number.isSafeInteger(Number(empaque.envases)) || Number(empaque.envases) <= 0) return false;
    if (empaque.modo === 'existente' && !empaque.presentacionId) return false;
    if (empaque.modo === 'nueva' && (!empaque.nombre.trim() || !Number.isFinite(Number(empaque.factor)) || Number(empaque.factor) <= 0)) return false;
    return empaque.cantidadBaseReal === '' || (Number.isFinite(Number(empaque.cantidadBaseReal)) && Number(empaque.cantidadBaseReal) > 0);
}

function EntradaPresentacion({ insumo, presentaciones, cantidadBase, onCantidadBaseChange, empaque, onEmpaqueChange }) {
    const disponibles = presentaciones.filter((p) => Number(p.insumo_id) === Number(insumo?.id));
    const totalBase = cantidadBaseVista(cantidadBase, empaque, disponibles);
    const unidad = insumo?.unidad_medida || 'unidad base';
    return (
        <div className="flex flex-col gap-2 rounded-md border border-slate-200 bg-white p-3">
            <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">Cómo registrar la cantidad:
                <select value={empaque.modo} onChange={(e) => onEmpaqueChange({ ...empaqueInicial, modo: e.target.value })} className="h-9 rounded-md border border-slate-300 bg-white px-2 text-xs">
                    <option value="base">Directamente en {unidad}</option>
                    <option value="existente">Presentación guardada</option>
                    <option value="nueva">Crear presentación en esta operación</option>
                </select>
            </label>
            {empaque.modo === 'base' ? (
                <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">Cantidad en {unidad}:
                    <Input type="number" step="0.0001" min="0.0001" required value={cantidadBase} onChange={(e) => onCantidadBaseChange(e.target.value)} className="bg-white h-9 text-xs" />
                </label>
            ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {empaque.modo === 'existente' ? (
                        <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1 sm:col-span-2">Presentación:
                            <select required value={empaque.presentacionId} onChange={(e) => onEmpaqueChange({ ...empaque, presentacionId: e.target.value })} className="h-9 rounded-md border border-slate-300 bg-white px-2 text-xs">
                                <option value="">-- Selecciona una presentación --</option>
                                {disponibles.map((p) => <option key={p.id} value={p.id}>{p.nombre} ({p.cantidad_base} {unidad})</option>)}
                            </select>
                        </label>
                    ) : (
                        <>
                            <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">Nombre del envase:
                                <Input required maxLength={100} placeholder="Bote Nescafé 170 g" value={empaque.nombre} onChange={(e) => onEmpaqueChange({ ...empaque, nombre: e.target.value })} className="bg-white h-9 text-xs" />
                            </label>
                            <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">Contenido nominal ({unidad}):
                                <Input type="number" step="0.0001" min="0.0001" required value={empaque.factor} onChange={(e) => onEmpaqueChange({ ...empaque, factor: e.target.value })} className="bg-white h-9 text-xs" />
                            </label>
                        </>
                    )}
                    <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">Número de envases cerrados:
                        <Input type="number" step="1" min="1" required value={empaque.envases} onChange={(e) => onEmpaqueChange({ ...empaque, envases: e.target.value })} className="bg-white h-9 text-xs" />
                    </label>
                    <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">Cantidad base real total ({unidad}, opcional):
                        <Input type="number" step="0.0001" min="0.0001" value={empaque.cantidadBaseReal} onChange={(e) => onEmpaqueChange({ ...empaque, cantidadBaseReal: e.target.value })} className="bg-white h-9 text-xs" />
                    </label>
                </div>
            )}
            {Number.isFinite(totalBase) && totalBase > 0 && <p className="m-0 text-xs font-semibold text-teal-700">Movimiento físico: {totalBase} {unidad}</p>}
        </div>
    );
}

export default function TabKardex({
    datos,
    cargarTodo,
    setMensaje,
    setError,
    limpiarAlertas
}) {
    // Buscador y Paginación de Insumos
    const [estadoStock, setEstadoStock] = useState('todos');
    const [busquedaInsumos, setBusquedaInsumos] = useState('');
    const [paginaInsumos, setPaginaInsumos] = useState(1);
    const [limitePorPaginaInsumos, setLimitePorPaginaInsumos] = useState(10);

    // Modal y Edición / Calibración de Insumos
    const [insumoAEditar, setInsumoAEditar] = useState(null);

    // Modal de Eliminación con Justificación
    const [insumoAEliminar, setInsumoAEliminar] = useState(null);

    // Registro de nuevo insumo
    const [insNombre, setInsNombre] = useState('');
    const [insUnidad, setInsUnidad] = useState('unidades');
    const [insStockIni, setInsStockIni] = useState('0');
    const [insCostoUni, setInsCostoUni] = useState('0');
    const [insStockSeg, setInsStockSeg] = useState('0');
    const [insTieneVencimiento, setInsTieneVencimiento] = useState(false);
    const [insFechaVencimiento, setInsFechaVencimiento] = useState('');
    const [insProveedor, setInsProveedor] = useState('');

    // Compra de insumo con CPP
    const [compraInsumoId, setCompraInsumoId] = useState(datos?.insumos?.[0]?.id || '');
    const [compraDistribuidora, setCompraDistribuidora] = useState('');
    const [compraNitProveedor, setCompraNitProveedor] = useState('');
    const [compraNroFactura, setCompraNroFactura] = useState('');
    const [compraFechaFactura, setCompraFechaFactura] = useState('');
    const [compraConFactura, setCompraConFactura] = useState(false);
    const [compraNroAutorizacionCuf, setCompraNroAutorizacionCuf] = useState('');
    const [compraCodigoControl, setCompraCodigoControl] = useState('0');
    const [compraCantidad, setCompraCantidad] = useState('');
    const [compraEmpaque, setCompraEmpaque] = useState(empaqueInicial);
    const [compraFechaVencimiento, setCompraFechaVencimiento] = useState('');
    const [compraCostoTotal, setCompraCostoTotal] = useState('');
    const [compraACorregir, setCompraACorregir] = useState(null);
    const [registrandoCompra, setRegistrandoCompra] = useState(false);
    const [revisionPrecios, setRevisionPrecios] = useState(0);

    function recargarTrasCompra() {
        setRevisionPrecios(revision => revision + 1);
        return cargarTodo?.();
    }
    const [textoQrEscaneado, setTextoQrEscaneado] = useState('');

    function procesarLecturaQR(texto) {
        if (!texto) return false;
        const limpia = texto.trim();
        // Caso 1: URL de SIAT en línea (ej. https://siat.impuestos.gob.bo/consulta/QR?nit=...&cuf=...&numero=...)
        if (limpia.includes('siat.impuestos.gob.bo') || (limpia.includes('?') && limpia.includes('nit='))) {
            try {
                const url = new URL(limpia);
                const nit = url.searchParams.get('nit');
                const cuf = url.searchParams.get('cuf');
                const numero = url.searchParams.get('numero');
                const t = url.searchParams.get('t');
                if (nit) setCompraNitProveedor(nit);
                if (numero) setCompraNroFactura(numero);
                if (cuf) setCompraNroAutorizacionCuf(cuf);
                if (t && !isNaN(Number(t))) setCompraCostoTotal(Number(t).toFixed(2));
                setCompraConFactura(true);
                setCompraCodigoControl('0');
                return true;
            } catch (_) {}
        }
        // Caso 2: Cadena separada por pipes (formato estándar de factura boliviana):
        // NIT|NRO_FACTURA|AUTORIZACION_O_CUF|FECHA|TOTAL|TOTAL_BASE|CODIGO_CONTROL|NIT_COMPRADOR|...
        if (limpia.includes('|')) {
            const partes = limpia.split('|');
            if (partes.length >= 4) {
                const nit = partes[0]?.trim();
                const nroFac = partes[1]?.trim();
                const cuf = partes[2]?.trim();
                const monto = partes[4]?.trim().replace(',', '.');
                const codControl = partes[6]?.trim() || '0';
                if (nit) setCompraNitProveedor(nit);
                if (nroFac) setCompraNroFactura(nroFac);
                if (cuf) setCompraNroAutorizacionCuf(cuf);
                if (monto && !isNaN(Number(monto))) setCompraCostoTotal(Number(monto).toFixed(2));
                if (codControl) setCompraCodigoControl(codControl);
                setCompraConFactura(true);
                return true;
            }
        }
        return false;
    }

    // Merma de insumo
    const [mermaInsId, setMermaInsId] = useState(datos?.insumos?.[0]?.id || '');
    const [mermaInsCantidad, setMermaInsCantidad] = useState('');
    const [mermaEmpaque, setMermaEmpaque] = useState(empaqueInicial);
    const [mermaInsMotivo, setMermaInsMotivo] = useState('');
    const [mermaInsConfirmando, setMermaInsConfirmando] = useState(false);
    const [mermaInsResultado, setMermaInsResultado] = useState(null);
    const [conteoInsumoId, setConteoInsumoId] = useState('');
    const [conteoPresentacionId, setConteoPresentacionId] = useState('');
    const [conteoEnvases, setConteoEnvases] = useState('0');
    const [conteoSueltos, setConteoSueltos] = useState('0');
    const [conteoMotivo, setConteoMotivo] = useState('');

    // Verificación de Integridad Kardex
    const [resultadoIntegridadKardex, setResultadoIntegridadKardex] = useState(null);

    const [mostrarKardex, setMostrarKardex] = useState(false);
    const encabezadoKardex = useRef(null);

    useEffect(() => {
        function abrirDesdeEnlace() {
            if (window.location.hash === '#kardex-insumos') {
                setMostrarKardex(true);
                encabezadoKardex.current?.focus({ preventScroll: true });
            }
        }
        abrirDesdeEnlace();
        window.addEventListener('hashchange', abrirDesdeEnlace);
        return () => window.removeEventListener('hashchange', abrirDesdeEnlace);
    }, []);

    useEffect(() => {
        if (!mostrarKardex) return;
        const encabezado = encabezadoKardex.current;
        if (window.location.hash === '#kardex-insumos' || encabezado.getBoundingClientRect().top > window.innerHeight / 2) {
            encabezado.scrollIntoView({ block: 'start' });
        }
    }, [mostrarKardex]);

    function cerrarKardex() {
        if (window.location.hash === '#kardex-insumos') {
            window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
        }
        setMostrarKardex(false);
        encabezadoKardex.current.focus();
    }

    const historial = useHistorialKardex(datos?.kardexDetallado, mostrarKardex);
    const { filtros, filtrar } = historial;

    // Filtro y Paginación de Insumos
    const listaInsumosCompleta = datos?.prediccionInsumos || [];
    const hoy = diaLocal.format(new Date());
    const limite = new Date(hoy);
    limite.setUTCDate(limite.getUTCDate() + 30);
    const hasta = limite.toISOString().slice(0, 10);
    const conFecha = ins => ins.stockActual > 0 && Boolean(fechaStock(ins));
    const alertas = [
        { id: 'todos', texto: 'Todos', incluye: () => true },
        { id: 'critico', texto: 'Stock crítico', incluye: critico },
        { id: 'comprar', texto: 'Por reponer', incluye: reponer }
    ];
    if (Number(datos?.configuracionNegocio?.usa_vencimiento)) {
        alertas.push({ id: 'proximos', texto: 'Por vencer', incluye: ins =>
            conFecha(ins) && fechaStock(ins) >= hoy && fechaStock(ins) <= hasta });
        if (estadoStock === 'vencidos' || listaInsumosCompleta.some(ins => conFecha(ins) && fechaStock(ins) < hoy)) {
            alertas.push({ id: 'vencidos', texto: 'Vencidos', incluye: ins => conFecha(ins) && fechaStock(ins) < hoy });
        }
    }
    const filtroStock = alertas.find(opcion => opcion.id === estadoStock) || alertas[0];
    const insumosFiltrados = listaInsumosCompleta.filter((ins) => {
        if (!filtroStock.incluye(ins)) return false;
        if (!busquedaInsumos.trim()) return true;
        const termino = busquedaInsumos.toLowerCase();
        return (
            (ins.nombre || '').toLowerCase().includes(termino) ||
            (ins.unidad || '').toLowerCase().includes(termino) ||
            (ins.estadoAlerta || '').toLowerCase().includes(termino)
        );
    });

    const totalPaginasInsumos = Math.max(1, Math.ceil(insumosFiltrados.length / limitePorPaginaInsumos));
    const paginaInsumosValida = Math.min(Math.max(1, paginaInsumos), totalPaginasInsumos);
    const inicioInsumos = (paginaInsumosValida - 1) * limitePorPaginaInsumos;
    const insumosPaginados = insumosFiltrados.slice(inicioInsumos, inicioInsumos + limitePorPaginaInsumos);

    function abrirModalEditarInsumo(ins) {
        const id = ins.insumoId || ins.id;
        setInsumoAEditar((datos?.insumos || []).find((i) => i.id === id) || ins);
    }

    function abrirModalEliminarInsumo(ins) {
        const id = ins.insumoId || ins.id;
        setInsumoAEliminar((datos?.insumos || []).find((i) => i.id === id) || ins);
    }

    async function handleCrearInsumo(e) {
        e.preventDefault();
        limpiarAlertas?.();
        try {
            const distLimpia = insProveedor.trim();
            const res = await crearInsumoAction({
                nombre: insNombre.trim(),
                unidadMedida: insUnidad,
                stockInicial: Number(insStockIni || 0),
                costoPorUnidad: Number(insCostoUni || 0),
                stockSeguridad: Number(insStockSeg || 0),
                fechaVencimiento: insTieneVencimiento && insFechaVencimiento ? insFechaVencimiento : null,
                proveedor: distLimpia || null
            });

            if (!res.ok) throw new Error(res.error || 'Error al crear el insumo.');

            setMensaje?.(`Material / Insumo "${insNombre}" registrado exitosamente.`);
            setInsNombre('');
            setInsStockIni('0');
            setInsCostoUni('0');
            setInsStockSeg('0');
            setInsTieneVencimiento(false);
            setInsFechaVencimiento('');
            setInsProveedor('');
            await cargarTodo?.();
        } catch (err) {
            setError?.(err.message);
        }
    }

    function seleccionarCompra(id, irAlFormulario = false) {
        if (registrandoCompra) return;
        if (String(id) !== String(compraInsumoId)) {
            if ((compraCantidad || compraCostoTotal || compraFechaVencimiento || compraEmpaque !== empaqueInicial) &&
                !window.confirm('¿Cambiar de insumo y limpiar la cantidad, el empaque, el costo y el vencimiento de la compra en curso?')) return;
            setCompraInsumoId(id);
            setCompraCantidad('');
            setCompraEmpaque(empaqueInicial);
            setCompraCostoTotal('');
            setCompraFechaVencimiento('');
        }
        if (irAlFormulario) {
            const panel = document.getElementById('compra-insumos');
            panel.focus({ preventScroll: true });
            panel.scrollIntoView({ block: 'start' });
        }
    }

    async function handleCompraCPP(e) {
        e.preventDefault();
        if (registrandoCompra) return;
        setRegistrandoCompra(true);
        limpiarAlertas?.();
        try {
            const insumoId = Number(compraInsumoId || datos?.insumos?.[0]?.id);
            const insumo = (datos?.insumos || []).find((i) => Number(i.id) === insumoId);
            const disponibles = (datos?.presentacionesStock || []).filter((p) => Number(p.insumo_id) === insumoId);
            const cantidadBase = cantidadBaseVista(compraCantidad, compraEmpaque, disponibles);
            if (!insumo || !empaqueValido(compraEmpaque) || !Number.isFinite(cantidadBase) || cantidadBase <= 0) {
                throw new Error('Selecciona un insumo y una cantidad válida.');
            }
            const distLimpia = compraDistribuidora.trim();
            const motivoCompra = distLimpia ? `Distribuidora: ${distLimpia}` : 'Compra con Costo Promedio Ponderado';

            const res = await comprarInsumoAction({
                insumoId,
                cantidadComprada: compraEmpaque.modo === 'base' ? compraCantidad : null,
                presentacion: datosPresentacion(compraEmpaque),
                costoTotalCompra: Number(compraCostoTotal),
                fechaVencimiento: compraFechaVencimiento || null,
                distribuidora: distLimpia || null,
                proveedorNit: compraNitProveedor.trim() || null,
                nroFacturaCompra: compraNroFactura.trim() || null,
                fechaFactura: compraConFactura ? compraFechaFactura || null : null,
                conFactura: compraConFactura,
                nroAutorizacionCuf: compraConFactura && compraNroAutorizacionCuf.trim() !== '' ? compraNroAutorizacionCuf.trim() : null,
                codigoControl: compraConFactura && compraCodigoControl.trim() !== '' ? compraCodigoControl.trim() : '0',
                motivo: motivoCompra
            });

            if (!res.ok) throw new Error(res.error || 'Error al registrar la compra.');

            const { compraId, cantidadBase: cantidadRegistrada } = res.data.compra;
            setMensaje?.(`Compra registrada: +${cantidadRegistrada ?? cantidadBase} ${insumo.unidad_medida}. CPP y costos de recetas recalculados. Para adjuntar fotos, abre la compra #${compraId} en Kardex.`);
            setCompraCantidad('');
            setCompraEmpaque(empaqueInicial);
            setCompraFechaVencimiento('');
            setCompraCostoTotal('');
            setCompraDistribuidora('');
            setCompraNitProveedor('');
            setCompraNroFactura('');
            setCompraFechaFactura('');
            setCompraConFactura(false);
            setCompraNroAutorizacionCuf('');
            setCompraCodigoControl('0');
            setTextoQrEscaneado('');
            await recargarTrasCompra();
        } catch (err) {
            setError?.(err.message);
        } finally {
            setRegistrandoCompra(false);
        }
    }

    async function handleConfirmarMermaInsumo() {
        limpiarAlertas?.();
        try {
            const listaIns = datos?.insumos || [];
            const insSel = listaIns.find((i) => String(i.id) === String(mermaInsId || listaIns[0]?.id));
            if (!insSel) throw new Error('Selecciona un material o insumo válido.');

            const disponibles = (datos?.presentacionesStock || []).filter((p) => Number(p.insumo_id) === Number(insSel.id));
            const cant = cantidadBaseVista(mermaInsCantidad, mermaEmpaque, disponibles);
            if (!empaqueValido(mermaEmpaque) || !Number.isFinite(cant) || cant <= 0) {
                throw new Error('La cantidad de merma debe ser mayor a 0.');
            }
            if (cant > Number(insSel.stock_actual || 0)) {
                throw new Error(`No puedes dar de baja ${cant} ${insSel.unidad_medida} porque el stock actual es ${insSel.stock_actual} ${insSel.unidad_medida}.`);
            }
            if (!mermaInsMotivo || mermaInsMotivo.trim().length < 3) {
                throw new Error('Ingresa un motivo descriptivo para la merma (mínimo 3 caracteres).');
            }

            const res = await mermaInsumoAction({
                insumoId: Number(insSel.id),
                cantidadPerdida: mermaEmpaque.modo === 'base' ? mermaInsCantidad : null,
                presentacion: datosPresentacion(mermaEmpaque),
                motivo: mermaInsMotivo.trim()
            });

            if (!res.ok) throw new Error(res.error || 'Error al registrar la merma de insumo.');

            const mermaData = res.data?.merma || {};
            setMermaInsResultado({
                insumoNombre: insSel.nombre,
                cantidadPerdida: cant,
                unidadMedida: insSel.unidad_medida || 'unidades',
                stockRestante: mermaData.stockRestante ?? (Number(insSel.stock_actual) - cant),
                costoPerdida: mermaData.costoPerdida ?? (cant * Number(insSel.costo_por_unidad)),
                motivo: mermaInsMotivo.trim()
            });

            setMermaInsCantidad('');
            setMermaEmpaque(empaqueInicial);
            setMermaInsMotivo('');
            setMermaInsConfirmando(false);
            setMensaje?.(`Merma de insumo registrada: -${cant} ${insSel.unidad_medida} de "${insSel.nombre}".`);
            await cargarTodo?.();
        } catch (err) {
            setError?.(err.message);
            setMermaInsConfirmando(false);
        }
    }

    async function handleConteoFisico(e) {
        e.preventDefault();
        limpiarAlertas?.();
        try {
            const res = await ajustarStockPorConteoAction({
                insumoId: Number(conteoInsumoId || datos?.insumos?.[0]?.id),
                presentacionId: conteoPresentacionId || null,
                envasesCerrados: conteoEnvases,
                sueltosBase: conteoSueltos,
                motivo: conteoMotivo.trim()
            });
            if (!res.ok) throw new Error(res.error || 'Error al registrar el conteo.');
            const ajuste = res.data?.ajuste;
            setMensaje?.(ajuste?.sinCambio
                ? 'Conteo igual al saldo del sistema; no se registró ajuste.'
                : `Conteo registrado: ${ajuste?.conteoBase} en unidad base (ajuste ${ajuste?.diferencia > 0 ? '+' : ''}${ajuste?.diferencia}).`);
            setConteoEnvases('0');
            setConteoSueltos('0');
            setConteoMotivo('');
            await cargarTodo?.();
        } catch (err) {
            setError?.(err.message);
        }
    }

    async function handleVerificarIntegridadKardex() {
        limpiarAlertas?.();
        try {
            const res = await verificarIntegridadKardexAction();
            if (!res.ok) throw new Error(res.error || 'Error al verificar la integridad del Kardex.');

            setResultadoIntegridadKardex(res.data?.integridadInsumos);
            if (res.data?.integridadInsumos?.integridadOk) {
                setMensaje?.('Verificación de Kardex completada: stock de insumos íntegro.');
            } else {
                setError?.('Se detectaron discrepancias en la conciliación del Kardex. Revisa el detalle en pantalla.');
            }
        } catch (err) {
            setError?.(err.message);
        }
    }

    const insumoCompra = (datos?.insumos || []).find((i) => String(i.id) === String(compraInsumoId || datos?.insumos?.[0]?.id));

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <nav aria-label="Secciones de insumos" className="enlaces-seccion">
                <a href="#stock-insumos">Existencias</a>
                <a href="#compra-insumos">Compras</a>
                <a href="#nuevo-insumo">Nuevo insumo</a>
                <a href="#mermas-insumos">Mermas</a>
                <a href="#conteo-insumos">Conteo</a>
                <a href="#kardex-insumos">Kardex</a>
            </nav>
            {/* SECCIÓN PUNTO DE REORDEN Y ESTADO DE INSUMOS */}
            <section id="stock-insumos" tabIndex={-1} className="bg-white min-w-0 p-3 sm:p-5 rounded-xl border border-slate-200">
                <div className="flex justify-between items-center flex-wrap gap-3 mb-4">
                    <div>
                        <h2 className="text-xl font-bold text-slate-900 m-0 flex items-center gap-2">
                            <Layers className="size-5 shrink-0 text-slate-700" />
                            <span>Existencias</span>
                        </h2>
                        <span className="text-xs text-slate-500">
                            {insumosFiltrados.length} de {listaInsumosCompleta.length}
                        </span>
                    </div>

                    {/* Buscador Rápido y Selector de Límite de Insumos */}
                    <div className="flex min-w-0 items-center gap-2 max-sm:w-full">
                        <div className="relative w-full min-w-0 sm:w-64">
                            <Input
                                type="text"
                                aria-label="Buscar insumo por nombre o alerta" placeholder="Buscar insumo…"
                                value={busquedaInsumos}
                                onChange={(e) => {
                                    setBusquedaInsumos(e.target.value);
                                    setPaginaInsumos(1);
                                }}
                                className="h-11 rounded-xl pr-8 text-base sm:text-sm bg-white"
                            />
                            {busquedaInsumos && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setBusquedaInsumos('');
                                        setPaginaInsumos(1);
                                    }}
                                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 font-bold text-xs"
                                    title="Limpiar búsqueda"
                                >
                                    <X className="w-3.5 h-3.5" />
                                </button>
                            )}
                        </div>

                        <select
                            value={limitePorPaginaInsumos}
                            onChange={(e) => {
                                setLimitePorPaginaInsumos(Number(e.target.value));
                                setPaginaInsumos(1);
                            }}
                            className="h-11 rounded-xl border border-slate-300 bg-white px-2.5 py-1 text-xs shadow-sm focus:outline-none"
                            title="Insumos por página"
                        >
                            <option value={5}>5 por pág.</option>
                            <option value={10}>10 por pág.</option>
                            <option value={20}>20 por pág.</option>
                            <option value={50}>50 por pág.</option>
                        </select>
                    </div>
                </div>

                <div role="group" aria-label="Filtrar existencias" className="mb-3 flex flex-wrap gap-1.5">
                    {alertas.map(opcion => (
                        <button key={opcion.id} type="button" aria-pressed={filtroStock.id === opcion.id}
                            onClick={() => { setEstadoStock(opcion.id); setPaginaInsumos(1); }}
                            className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border px-2.5 max-sm:grow text-xs font-medium text-slate-700 hover:bg-slate-50 aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-white sm:text-sm">
                            {opcion.texto}
                            <span className="font-bold tabular-nums">{listaInsumosCompleta.filter(opcion.incluye).length}</span>
                        </button>
                    ))}
                </div>
                {filtroStock.id === 'proximos' && <p className="mb-3 text-xs text-slate-600">Con saldo y vencimiento entre hoy y los próximos 30 días, según la hora de Bolivia.</p>}

                {listaInsumosCompleta.length === 0 ? (
                    <p className="text-slate-500 text-sm">No hay materiales o insumos registrados todavía.</p>
                ) : insumosFiltrados.length === 0 ? (
                    <div className="p-8 text-center text-slate-500 bg-slate-50 rounded-lg text-sm">
                        No hay insumos que coincidan con estos filtros.
                    </div>
                ) : (
                    <>
                        <div className="overflow-x-auto border border-slate-200 rounded-lg">
                            <Table className="tabla-adaptable">
                                <TableHeader>
                                    <TableRow className="bg-slate-50">
                                        <TableHead className="font-bold text-slate-900">Insumo</TableHead>
                                        <TableHead className="font-bold text-slate-900">Stock Actual</TableHead>
                                        <TableHead className="font-bold text-slate-900">Consumo Diario Prom.</TableHead>
                                        <TableHead className="font-bold text-slate-900">Punto Reorden (ROP)</TableHead>
                                        <TableHead className="font-bold text-slate-900">Compra Sugerida</TableHead>
                                        <TableHead className="font-bold text-slate-900">Costo Estimado</TableHead>
                                        <TableHead className="font-bold text-slate-900">Estado / Alerta</TableHead>
                                        <TableHead className="font-bold text-slate-900">Vencimiento</TableHead>
                                        <TableHead className="font-bold text-slate-900 text-center">Acciones</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {insumosPaginados.map((ins) => (
                                        <FilaAdaptable key={ins.insumoId} tipo="insumos" nombre={ins.nombre}>
                                            <TableCell className="font-bold text-slate-900">{ins.nombre}</TableCell>
                                            <TableCell>{ins.stockActual} {ins.unidad}</TableCell>
                                            <TableCell>{ins.consumoPromedioDiario} {ins.unidad}/día</TableCell>
                                            <TableCell>{ins.puntoReordenROP} {ins.unidad}</TableCell>
                                            <TableCell>{ins.cantidadSugeridaCompra} {ins.unidad}</TableCell>
                                            <TableCell>Bs {ins.costoEstimadoCompra.toFixed(2)}</TableCell>
                                            <TableCell>
                                                <Badge title={ins.estadoAlerta} className={critico(ins)
                                                    ? 'bg-rose-50 text-rose-800 border-rose-200'
                                                    : reponer(ins) ? 'bg-amber-50 text-amber-900 border-amber-200'
                                                    : 'bg-teal-50 text-teal-800 border-teal-200'}>
                                                    {critico(ins) ? 'Crítico' : reponer(ins) ? 'Por reponer' : ins.estadoAlerta}
                                                </Badge>
                                            </TableCell>
                                            <TableCell>
                                                {ins.fechaVencimiento || ins.fecha_vencimiento ? (
                                                    <Badge variant="outline" className="bg-amber-50 text-amber-800 border-amber-300 font-medium text-[11px] whitespace-nowrap inline-flex items-center gap-1">
                                                        <Clock className="w-3 h-3 text-amber-700" />
                                                        <span>{conFecha(ins) && fechaStock(ins) < hoy ? 'Vencido · ' : ''}{fechaStock(ins)}</span>
                                                    </Badge>
                                                ) : (
                                                    <span className="text-slate-400 text-xs italic">-</span>
                                                )}
                                            </TableCell>
                                            <TableCell className="px-1.5 py-1 text-center">
                                                <div className="flex items-center justify-center gap-1.5">
                                                    {(critico(ins) || reponer(ins)) && (
                                                        <button type="button" disabled={registrandoCompra} aria-label={`Registrar compra de ${ins.nombre}`}
                                                            className="min-h-11 rounded-xl bg-teal-50 px-1 text-xs font-semibold text-teal-800 hover:bg-teal-100 disabled:opacity-50 sm:px-3 sm:text-sm"
                                                            onClick={() => seleccionarCompra(ins.insumoId, true)}>Registrar compra</button>
                                                    )}
                                                    <AccionFila accion="Editar" objeto={ins.nombre}
                                                        onClick={() => abrirModalEditarInsumo(ins)} />
                                                    <AccionFila accion="Eliminar" objeto={ins.nombre}
                                                        onClick={() => abrirModalEliminarInsumo(ins)} />
                                                </div>
                                            </TableCell>
                                        </FilaAdaptable>
                                    ))}
                                </TableBody>
                            </Table>
                        </div>

                        {/* Barra de Paginación */}
                        {totalPaginasInsumos > 1 && (
                            <div className="flex justify-between items-center mt-3 pt-3 border-t border-slate-200 flex-wrap gap-2">
                                <span className="text-xs text-slate-500">
                                    Mostrando {inicioInsumos + 1} - {Math.min(inicioInsumos + limitePorPaginaInsumos, insumosFiltrados.length)} de {insumosFiltrados.length}
                                </span>
                                <div className="flex gap-1.5 items-center">
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        disabled={paginaInsumosValida <= 1}
                                        onClick={() => setPaginaInsumos((p) => Math.max(1, p - 1))}
                                        className="h-7 text-xs flex items-center gap-1"
                                    >
                                        <ChevronLeft className="w-3.5 h-3.5" />
                                        <span>Anterior</span>
                                    </Button>
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        disabled={paginaInsumosValida >= totalPaginasInsumos}
                                        onClick={() => setPaginaInsumos((p) => Math.min(totalPaginasInsumos, p + 1))}
                                        className="h-7 text-xs flex items-center gap-1"
                                    >
                                        <span>Siguiente</span>
                                        <ChevronRight className="w-3.5 h-3.5" />
                                    </Button>
                                </div>
                            </div>
                        )}
                    </>
                )}
            </section>

            <Intermedios insumos={datos?.insumos || []} cargarTodo={cargarTodo} />
            <Ordenes insumos={datos?.insumos || []} presentaciones={datos?.presentacionesStock || []}
                cargarTodo={recargarTrasCompra} />
            <Precios insumos={datos?.insumos || []} kardex={datos?.kardexDetallado?.kardexInsumos || []}
                revision={revisionPrecios} />
            {/* FORMULARIOS DE COMPRA Y CREACIÓN DE INSUMOS */}
            <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-2">
                <section id="compra-insumos" tabIndex={-1} className="bg-white min-w-0 p-3 sm:p-5 rounded-xl border border-slate-200 flex flex-col gap-3">
                    <h3 className="text-lg font-bold text-slate-900 m-0">Registrar compra</h3>
                    <p className="text-xs text-slate-600">Actualiza el costo promedio ponderado (CPP) según la NIC 2.</p>
                    <form onSubmit={handleCompraCPP} className="flex flex-col gap-3">
                        <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">
                            Seleccionar Material / Insumo:
                            <select value={compraInsumoId} disabled={registrandoCompra} onChange={e => seleccionarCompra(e.target.value)} className="w-full h-9 rounded-md border border-slate-300 bg-white px-3 py-1 text-sm shadow-sm focus:outline-none">
                                {(datos?.insumos || []).map((i) => (
                                    <option key={i.id} value={i.id}>
                                        {i.nombre} (Stock: {i.stock_actual} {i.unidad_medida})
                                    </option>
                                ))}
                            </select>
                        </label>
                        {/* Lector / Autocompletado de Factura por QR */}
                        <div className="bg-amber-50/70 border border-amber-200 rounded-lg p-2.5">
                            <div className="flex items-center justify-between pb-1">
                                <span className="text-[11px] font-bold text-amber-900 flex items-center gap-1.5">
                                    <QrCode className="w-3.5 h-3.5 text-amber-700" />
                                    <span>Autocompletar con Lector QR de Factura (Pistola o Pegar texto)</span>
                                </span>
                                <span className="text-[10px] text-amber-700 font-semibold">SIAT / Bolivia</span>
                            </div>
                            <Input
                                type="text"
                                placeholder="Apunta la pistola lectora al QR o pega el texto del QR aquí..."
                                value={textoQrEscaneado}
                                onChange={(e) => {
                                    const val = e.target.value;
                                    setTextoQrEscaneado(val);
                                    procesarLecturaQR(val);
                                }}
                                className="bg-white text-xs placeholder:text-slate-400 h-8 border-amber-300 focus:ring-amber-500"
                            />
                        </div>

                        <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">
                            Nombre de la distribuidora:
                            <Input
                                type="text"
                                placeholder="Nombre de la distribuidora"
                                value={compraDistribuidora}
                                onChange={(e) => setCompraDistribuidora(e.target.value)}
                                className="bg-white"
                            />
                        </label>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">
                                NIT Proveedor (Opcional):
                                <Input
                                    type="text"
                                    placeholder="NIT del proveedor"
                                    value={compraNitProveedor}
                                    onChange={(e) => setCompraNitProveedor(e.target.value)}
                                    className="bg-white"
                                />
                            </label>
                            <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">
                                N° Factura (Opcional):
                                <Input
                                    type="text"
                                    placeholder="N° de factura"
                                    value={compraNroFactura}
                                    onChange={(e) => {
                                        setCompraNroFactura(e.target.value);
                                        if (e.target.value.trim() !== '') setCompraConFactura(true);
                                    }}
                                    className="bg-white"
                                />
                            </label>
                        </div>
                        <label className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer pt-1">
                            <input
                                type="checkbox"
                                checked={compraConFactura}
                                onChange={(e) => setCompraConFactura(e.target.checked)}
                                className="rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                            />
                            <span>Compra con Factura Fiscal (Genera Crédito Fiscal IVA)</span>
                        </label>
                        {compraConFactura && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 bg-teal-50/50 border border-teal-100 rounded-lg">
                                <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">
                                    Fecha real de la factura:
                                    <Input type="date" value={compraFechaFactura} onChange={(e) => setCompraFechaFactura(e.target.value)} className="bg-white" />
                                </label>
                                <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">
                                    N° Autorización / CUF (Opcional):
                                    <Input
                                        type="text"
                                        placeholder="Ej. 4A5B6C7D... o N° autorización"
                                        value={compraNroAutorizacionCuf}
                                        onChange={(e) => setCompraNroAutorizacionCuf(e.target.value)}
                                        className="bg-white"
                                    />
                                </label>
                                <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">
                                    Código de Control:
                                    <Input
                                        type="text"
                                        placeholder="0"
                                        value={compraCodigoControl}
                                        onChange={(e) => setCompraCodigoControl(e.target.value)}
                                        className="bg-white"
                                    />
                                </label>
                            </div>
                        )}
                        <EntradaPresentacion insumo={insumoCompra} presentaciones={datos?.presentacionesStock || []} cantidadBase={compraCantidad} onCantidadBaseChange={setCompraCantidad} empaque={compraEmpaque} onEmpaqueChange={setCompraEmpaque} />
                        <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">Vencimiento informativo de esta compra (opcional):
                            <Input type="date" value={compraFechaVencimiento} onChange={(e) => setCompraFechaVencimiento(e.target.value)} className="bg-white" />
                        </label>
                        <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">
                            Costo Total Pagado por la Compra (Bs):
                            <Input type="number" step="0.01" placeholder="Ej. 150.00" required value={compraCostoTotal} onChange={(e) => setCompraCostoTotal(e.target.value)} className="bg-white" />
                        </label>
                        <Button type="submit" disabled={registrandoCompra} className="bg-slate-900 hover:bg-slate-800 text-white font-bold mt-1">
                            {registrandoCompra ? 'Registrando compra…' : 'Registrar Compra y Actualizar Costos'}
                        </Button>
                    </form>
                </section>

                <section id="nuevo-insumo" tabIndex={-1} className="bg-white min-w-0 p-3 sm:p-5 rounded-xl border border-slate-200 flex flex-col gap-3">
                    <h3 className="text-lg font-bold text-slate-900 m-0">Nuevo insumo</h3>
                    <form onSubmit={handleCrearInsumo} className="flex flex-col gap-3">
                        <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">
                            Nombre del Material, Pieza o Ingrediente:
                            <Input placeholder="Nombre del material o insumo" required value={insNombre} onChange={(e) => setInsNombre(e.target.value)} className="bg-white" />
                        </label>
                        <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">
                            Unidad de Medida (Sistema Métrico o Unidades):
                            <select value={insUnidad} onChange={(e) => setInsUnidad(e.target.value)} className="w-full h-9 rounded-md border border-slate-300 bg-white px-3 py-1 text-sm shadow-sm focus:outline-none">
                                {OPCIONES_UNIDADES_MEDIDA.map((u) => (
                                    <option key={u.valor} value={u.valor}>
                                        {u.etiqueta}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">
                            Stock Inicial Disponible en Almacén:
                            <Input type="number" step="0.01" min="0" placeholder="Cantidad actual (0 si aún no compraste)" value={insStockIni} onChange={(e) => setInsStockIni(e.target.value)} className="bg-white" />
                        </label>
                        <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">
                            Costo por unidad (Bs):
                            <Input type="number" step="0.0001" min="0" placeholder="Cuánto cuesta 1 unidad en Bs" value={insCostoUni} onChange={(e) => setInsCostoUni(e.target.value)} className="bg-white" />
                        </label>
                        <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">
                            Stock de Seguridad (Reserva mínima para alerta de reposición):
                            <Input type="number" step="0.01" min="0" placeholder="Cantidad mínima antes de alertar" value={insStockSeg} onChange={(e) => setInsStockSeg(e.target.value)} className="bg-white" />
                        </label>
                        <div className="flex items-center gap-2 py-0.5">
                            <input
                                type="checkbox"
                                id="checkInsVencimientoTab"
                                checked={insTieneVencimiento}
                                onChange={(e) => {
                                    setInsTieneVencimiento(e.target.checked);
                                    if (!e.target.checked) setInsFechaVencimiento('');
                                }}
                                className="rounded border-slate-300 text-teal-600 focus:ring-teal-500 cursor-pointer"
                            />
                            <label htmlFor="checkInsVencimientoTab" className="text-xs font-medium text-slate-700 cursor-pointer">
                                ¿Tiene fecha de vencimiento?
                            </label>
                        </div>
                        {insTieneVencimiento && (
                            <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">
                                Fecha de Vencimiento:
                                <Input type="date" required={insTieneVencimiento} value={insFechaVencimiento} onChange={(e) => setInsFechaVencimiento(e.target.value)} className="bg-white" />
                            </label>
                        )}
                        <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">
                            Proveedor:
                            <Input
                                type="text"
                                placeholder="Nombre de proveedor"
                                value={insProveedor}
                                onChange={(e) => setInsProveedor(e.target.value)}
                                className="bg-white"
                            />
                        </label>
                        <Button type="submit" className="bg-teal-600 hover:bg-teal-700 text-white font-bold mt-1">
                            Crear Material / Insumo
                        </Button>
                    </form>
                </section>
            </div>

            {/* FORMULARIO DE MERMAS DE INSUMOS */}
            <section id="mermas-insumos" tabIndex={-1} className="bg-red-50/40 min-w-0 p-3 sm:p-5 rounded-xl border border-red-200 flex flex-col gap-3">
                <h3 className="text-lg font-bold text-red-800 m-0 flex items-center gap-2">
                    <AlertTriangle className="w-5 h-5 text-red-700" />
                    <span>Registrar Merma / Desperdicio de Material o Insumo</span>
                </h3>
                {(() => {
                    const listaIns = datos?.insumos || [];
                    if (listaIns.length === 0) {
                        return <p className="m-0 text-slate-500 text-xs">No hay materiales o insumos registrados.</p>;
                    }
                    const insSel = listaIns.find((i) => String(i.id) === String(mermaInsId || listaIns[0]?.id)) || listaIns[0];
                    const stockIns = Number(insSel?.stock_actual ?? 0);
                    const costoUnitIns = Number(insSel?.costo_por_unidad ?? 0);
                    const disponibles = (datos?.presentacionesStock || []).filter((p) => Number(p.insumo_id) === Number(insSel.id));
                    const cantInsNum = cantidadBaseVista(mermaInsCantidad, mermaEmpaque, disponibles);
                    const perdidaInsBs = Number((Math.max(0, Number.isFinite(cantInsNum) ? cantInsNum : 0) * costoUnitIns).toFixed(2));
                    const superaStockIns = cantInsNum > stockIns;

                    return (
                        <div className="flex flex-col gap-3">
                            <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">
                                Insumo ({insSel?.unidad_medida || 'u.'}):
                                <select
                                    value={mermaInsId || insSel?.id}
                                    onChange={(e) => {
                                        setMermaInsId(e.target.value);
                                        setMermaInsCantidad('');
                                        setMermaEmpaque(empaqueInicial);
                                        setMermaInsConfirmando(false);
                                        setMermaInsResultado(null);
                                    }}
                                    className="w-full h-9 rounded-md border border-slate-300 bg-white px-2 text-xs shadow-sm focus:outline-none"
                                >
                                    {listaIns.map((i) => (
                                        <option key={i.id} value={i.id}>
                                            {i.nombre} (Stock: {i.stock_actual} {i.unidad_medida})
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <EntradaPresentacion insumo={insSel} presentaciones={datos?.presentacionesStock || []} cantidadBase={mermaInsCantidad} onCantidadBaseChange={(valor) => { setMermaInsCantidad(valor); setMermaInsConfirmando(false); }} empaque={mermaEmpaque} onEmpaqueChange={(valor) => { setMermaEmpaque(valor); setMermaInsConfirmando(false); }} />
                            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 items-end">

                                <div className="bg-red-50 border border-red-200 rounded-md p-2 text-right h-9 flex flex-col justify-center">
                                    <div className="text-[10px] text-red-800 font-bold uppercase">Pérdida Estimada</div>
                                    <div className="text-sm font-bold text-red-700">Bs {perdidaInsBs.toFixed(2)}</div>
                                </div>
                                <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">
                                    Motivo de Merma (Obligatorio):
                                    <Input
                                        type="text"
                                        placeholder="Ej. Derrame, caducidad..."
                                        value={mermaInsMotivo}
                                        onChange={(e) => {
                                            setMermaInsMotivo(e.target.value);
                                            setMermaInsConfirmando(false);
                                        }}
                                        className="bg-white h-9 text-xs"
                                    />
                                </label>
                                <div>
                                    {!mermaInsConfirmando ? (
                                        <Button
                                            type="button"
                                            disabled={!insSel || stockIns <= 0 || !empaqueValido(mermaEmpaque) || !Number.isFinite(cantInsNum) || cantInsNum <= 0 || superaStockIns || !mermaInsMotivo || mermaInsMotivo.trim().length < 3}
                                            onClick={() => setMermaInsConfirmando(true)}
                                            className="w-full bg-red-600 hover:bg-red-700 text-white font-bold h-9 text-xs disabled:opacity-50"
                                        >
                                            Dar de Baja
                                        </Button>
                                    ) : (
                                        <div className="flex gap-1.5">
                                            <Button
                                                type="button"
                                                size="sm"
                                                onClick={handleConfirmarMermaInsumo}
                                                className="h-9 text-xs bg-red-600 hover:bg-red-700 text-white font-bold flex-1"
                                            >
                                                Confirmar (-{cantInsNum})
                                            </Button>
                                            <Button
                                                type="button"
                                                size="sm"
                                                variant="secondary"
                                                onClick={() => setMermaInsConfirmando(false)}
                                                className="h-9 text-xs"
                                            >
                                                Cancelar
                                            </Button>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    );
                })()}
                {mermaInsResultado && (
                    <div className="mt-1 bg-emerald-50 border border-emerald-200 rounded-md p-2.5 text-xs text-emerald-800">
                        <strong>Merma de insumo registrada:</strong> {mermaInsResultado.insumoNombre} (-{mermaInsResultado.cantidadPerdida} {mermaInsResultado.unidadMedida}) | Stock restante: <strong>{mermaInsResultado.stockRestante} {mermaInsResultado.unidadMedida}</strong> | Pérdida: <strong>Bs {Number(mermaInsResultado.costoPerdida || 0).toFixed(2)}</strong>
                    </div>
                )}
            </section>

            <section id="conteo-insumos" tabIndex={-1} className="bg-white min-w-0 p-3 sm:p-5 rounded-xl border border-slate-200 flex flex-col gap-3">
                <h3 className="text-lg font-bold text-slate-900 m-0">Conteo físico de insumos</h3>
                <p className="text-xs text-slate-600 m-0">Ajuste inmediato de un insumo. Para guardar avances y revisar movimientos desde el corte, abre Inventario físico desde el celular.</p>
                {(() => {
                    const insumo = (datos?.insumos || []).find((i) => String(i.id) === String(conteoInsumoId || datos?.insumos?.[0]?.id));
                    const presentaciones = (datos?.presentacionesStock || []).filter((p) => Number(p.insumo_id) === Number(insumo?.id));
                    const presentacion = presentaciones.find((p) => String(p.id) === String(conteoPresentacionId));
                    const total = Number(conteoEnvases) * Number(presentacion?.cantidad_base || 0) + Number(conteoSueltos);
                    const diferencia = Number((total - Number(insumo?.stock_actual || 0)).toFixed(4));
                    return (
                        <form onSubmit={handleConteoFisico} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">Insumo a contar:
                                <select value={conteoInsumoId || insumo?.id || ''} onChange={(e) => { setConteoInsumoId(e.target.value); setConteoPresentacionId(''); setConteoEnvases('0'); setConteoSueltos('0'); }} className="h-9 rounded-md border border-slate-300 bg-white px-2 text-xs">
                                    {(datos?.insumos || []).map((i) => <option key={i.id} value={i.id}>{i.nombre} ({i.unidad_medida})</option>)}
                                </select>
                            </label>
                            <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">Presentación de envases cerrados:
                                <select value={conteoPresentacionId} onChange={(e) => { setConteoPresentacionId(e.target.value); setConteoEnvases('0'); }} className="h-9 rounded-md border border-slate-300 bg-white px-2 text-xs">
                                    <option value="">Solo cantidad suelta</option>
                                    {presentaciones.map((p) => <option key={p.id} value={p.id}>{p.nombre} ({p.cantidad_base} {insumo?.unidad_medida})</option>)}
                                </select>
                            </label>
                            <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">Envases cerrados (enteros):
                                <Input type="number" min="0" step="1" disabled={!conteoPresentacionId} value={conteoEnvases} onChange={(e) => setConteoEnvases(e.target.value)} className="bg-white h-9 text-xs" />
                            </label>
                            <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1">Cantidad suelta ({insumo?.unidad_medida || 'unidad base'}):
                                <Input type="number" min="0" step="0.0001" required value={conteoSueltos} onChange={(e) => setConteoSueltos(e.target.value)} className="bg-white h-9 text-xs" />
                            </label>
                            <label className="text-xs font-semibold text-slate-700 flex flex-col gap-1 sm:col-span-2">Motivo del conteo:
                                <Input required minLength={3} value={conteoMotivo} onChange={(e) => setConteoMotivo(e.target.value)} placeholder="Ej. Conteo físico de cierre" className="bg-white h-9 text-xs" />
                            </label>
                            <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2">
                                <p className="m-0 text-xs text-slate-700">Saldo: {insumo?.stock_actual ?? 0} {insumo?.unidad_medida} · Conteo: {Number.isFinite(total) ? total : '—'} {insumo?.unidad_medida} · Diferencia: {Number.isFinite(diferencia) ? diferencia : '—'}</p>
                                <Button type="submit" disabled={!insumo || !Number.isFinite(total) || total < 0 || !Number.isSafeInteger(Number(conteoEnvases)) || Number(conteoEnvases) < 0 || (!conteoPresentacionId && Number(conteoEnvases) > 0)} className="bg-slate-900 hover:bg-slate-800 text-white">Registrar conteo</Button>
                            </div>
                        </form>
                    );
                })()}
            </section>

            <div className="min-w-0 rounded-xl border border-slate-200 bg-white">
                <h2>
                    <EncabezadoDesplegable
                        id="kardex-insumos"
                        ref={encabezadoKardex}
                        abierto={mostrarKardex}
                        aria-controls="contenido-kardex"
                        onClick={() => mostrarKardex ? cerrarKardex() : setMostrarKardex(true)}
                        className="scroll-mt-20 border-0 p-3 text-base font-semibold sm:px-5"
                    >
                        Kardex
                        <span className="sr-only">{mostrarKardex ? 'Ocultar Kardex' : 'Desplegar Kardex'}</span>
                        <span className="mt-0.5 block text-xs font-normal text-slate-600">
                            {historial.error ? 'Revisa los filtros o la consulta' : historial.cargando ? 'Cargando movimientos…'
                                : `${historial.filas.length} ${historial.filas.length === 1 ? 'movimiento' : 'movimientos'} en esta página`}
                        </span>
                        {resultadoIntegridadKardex?.integridadOk === false && (
                            <span className="block text-sm text-red-800">Descuadres detectados en la auditoría</span>
                        )}
                    </EncabezadoDesplegable>
                </h2>
                <div id="contenido-kardex" hidden={!mostrarKardex} className="panel-desplegable">
                    <div className="flex min-w-0 flex-col gap-4 border-t border-slate-100 p-3 sm:p-5">
                        <section className="flex min-w-0 flex-col gap-3 border-b border-slate-200 pb-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                    <h3 className="flex items-center gap-2 text-sm font-semibold sm:text-base">
                                        <ShieldCheck aria-hidden="true" className="size-4 shrink-0 text-primary" />
                                        Integridad del inventario (NIC 2)
                                    </h3>
                                    <p className="mt-1 text-xs text-slate-600">
                                        Compara las existencias con los movimientos registrados.
                                    </p>
                                </div>
                                <Button
                                    type="button"
                                    onClick={handleVerificarIntegridadKardex}
                                    variant="outline"
                                    className="h-auto min-h-11 w-full whitespace-normal rounded-xl text-primary sm:w-auto"
                                >
                                    Auditar Integridad del Kardex Ahora
                                </Button>
                            </div>
                            {resultadoIntegridadKardex && (
                                <div className={`p-3 rounded-lg border text-xs ${
                                    resultadoIntegridadKardex.integridadOk
                                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                        : 'bg-red-50 border-red-200 text-red-800'
                                }`}>
                                    <strong className="text-sm">
                                        {resultadoIntegridadKardex.integridadOk
                                            ? 'Estado: 100% Íntegro'
                                            : 'Estado: Discrepancias detectadas'}
                                    </strong>
                                    <div className="mt-1 text-slate-700">
                                        Insumos auditados: <strong>{resultadoIntegridadKardex.totalInsumos ?? 0}</strong> | Descuadres: <strong>{resultadoIntegridadKardex.totalDescuadres ?? 0}</strong>
                                    </div>
                                </div>
                            )}
                        </section>

                        {/* TABLA KARDEX CRONOLÓGICO DE INSUMOS */}
                        <section aria-labelledby="titulo-kardex-insumos" className="relative flex min-w-0 flex-col gap-3">
                            <h3 id="titulo-kardex-insumos" className="sr-only">Kardex Cronológico de Materiales e Insumos</h3>
                            <div className="grid grid-cols-2 items-end gap-2 sm:gap-3 xl:grid-cols-5">
                                <label className="col-span-2 min-w-0 text-sm font-medium sm:col-span-1">
                                    Tipo de movimiento
                                    <select className="mt-1 h-11 w-full rounded-lg border border-slate-300 bg-white px-2"
                                        value={filtros.tipo} onChange={e => filtrar({ tipo: e.target.value })}>
                                        <option value="">Todos los movimientos</option>
                                        {Object.entries(TIPOS_KARDEX).map(([tipo, nombre]) => (
                                            <option key={tipo} value={tipo}>{nombre}</option>
                                        ))}
                                    </select>
                                </label>
                                <label className="col-span-2 min-w-0 text-sm font-medium sm:col-span-1">
                                    Insumo del Kardex
                                    <select className="mt-1 h-11 w-full rounded-lg border border-slate-300 bg-white px-2"
                                        value={filtros.insumoId} onChange={e => filtrar({ insumoId: e.target.value })}>
                                        <option value="">Todos los insumos</option>
                                        {(datos?.insumos || []).map(i => <option key={i.id} value={i.id}>{i.nombre}</option>)}
                                    </select>
                                </label>
                                <label className="min-w-0 text-sm font-medium">
                                    Registro desde
                                    <Input type="date" className="mt-1 h-11 min-w-0 px-1.5 text-xs sm:px-3 sm:text-sm" value={filtros.desde}
                                        onChange={e => filtrar({ desde: e.target.value })} />
                                </label>
                                <label className="min-w-0 text-sm font-medium">
                                    Registro hasta
                                    <Input type="date" className="mt-1 h-11 min-w-0 px-1.5 text-xs sm:px-3 sm:text-sm" value={filtros.hasta}
                                        onChange={e => filtrar({ hasta: e.target.value })} />
                                </label>
                                <Button type="button" variant="outline" className="col-span-2 min-h-11 rounded-xl xl:col-span-1" onClick={() => filtrar(filtrosIniciales)}>
                                    Limpiar filtros
                                </Button>
                            </div>
                            {filtros.tipo === 'compra' && (
                                <p className="text-xs text-slate-600">
                                    Incluye las compras que luego se corrigieron. Consulta sus cambios en Reemplazos de compra.
                                </p>
                            )}
                            {historial.error ? (
                                <div role="alert" className="text-sm text-red-700">
                                    {historial.error}
                                    {historial.reintentar && (
                                        <Button type="button" variant="outline" size="sm" className="ml-2" onClick={historial.reintentar}>Reintentar</Button>
                                    )}
                                </div>
                            ) : historial.cargando ? (
                                <p role="status" className="text-sm text-slate-600">Buscando movimientos…</p>
                            ) : historial.filas.length === 0 ? (
                                <p role="status" className="text-sm text-slate-600">No hay movimientos para estos filtros.</p>
                            ) : (
                                <div className="overflow-x-auto max-h-[65dvh] md:max-h-80 border border-slate-200 rounded-lg">
                                    <Table className="tabla-adaptable text-xs">
                                        <TableHeader className="sticky top-0 bg-slate-50">
                                            <TableRow>
                                                <TableHead className="font-bold text-slate-900">ID</TableHead>
                                                <TableHead className="font-bold text-slate-900">Fecha y hora de registro</TableHead>
                                                <TableHead className="font-bold text-slate-900">Insumo</TableHead>
                                                <TableHead className="font-bold text-slate-900">Tipo</TableHead>
                                                <TableHead className="font-bold text-slate-900 text-right">Cantidad</TableHead>
                                                <TableHead className="font-bold text-slate-900">Presentación registrada</TableHead>
                                                <TableHead className="font-bold text-slate-900 text-right">Stock Resultante</TableHead>
                                                <TableHead className="font-bold text-slate-900 text-right">CPP Resultante</TableHead>
                                                <TableHead className="font-bold text-slate-900 text-right">Costo Total</TableHead>
                                                <TableHead className="font-bold text-slate-900">Motivo / Proveedor</TableHead>
                                            </TableRow>
                                        </TableHeader>
                                        <TableBody>
                                            {historial.filas.map((k) => (
                                                <FilaAdaptable key={k.id} tipo="kardex" nombre={`movimiento ${k.id} de ${k.item_nombre}`}>
                                                    <TableCell>#{k.id}</TableCell>
                                                    <TableCell className="whitespace-nowrap">
                                                        {k.fecha_hora}
                                                        {k.fecha_factura && <div className="text-slate-600">Factura del {k.fecha_factura}</div>}
                                                    </TableCell>
                                                    <TableCell className="font-bold">{k.item_nombre}</TableCell>
                                                    <TableCell>
                                                        {k.tipo === 'merma' ? (
                                                            <Badge variant="destructive" className="bg-red-100 text-red-800 border-red-300 hover:bg-red-100 font-bold text-[10px]">
                                                                MERMA
                                                            </Badge>
                                                        ) : k.tipo === 'consumo_venta' ? (
                                                            <Badge variant="outline" className="bg-teal-50 text-teal-700 border-teal-300 font-bold text-[10px]">
                                                                CONSUMO VENTA
                                                            </Badge>
                                                        ) : k.tipo === 'produccion' || k.tipo === 'consumo_produccion' ? (
                                                            <Badge variant="outline" className="bg-indigo-50 text-indigo-900 text-[10px]">
                                                                {k.tipo === 'produccion' ? 'PRODUCCIÓN' : 'CONSUMO DE PRODUCCIÓN'}
                                                            </Badge>
                                                        ) : k.tipo === 'compra' ? (
                                                            <Badge className="bg-emerald-100 text-emerald-800 border-emerald-300 hover:bg-emerald-100 font-bold text-[10px]">
                                                                {k.movimiento_origen_id ? 'REEMPLAZO · CPP PROVISIONAL' : 'COMPRA'}
                                                            </Badge>
                                                        ) : k.tipo === 'reverso_compra' ? (
                                                            <Badge variant="outline" className="bg-amber-50 text-amber-900 border-amber-300 font-bold text-[10px]">CIERRE DE CORRECCIÓN</Badge>
                                                        ) : (
                                                            <Badge variant="secondary" className="font-bold text-[10px]">
                                                                {(TIPOS_KARDEX[k.tipo] || k.tipo).toUpperCase()}
                                                            </Badge>
                                                        )}
                                                    </TableCell>
                                                    <TableCell className="text-right font-bold">
                                                        {k.tipo === 'merma' || k.tipo === 'consumo_venta' ? `-${k.cantidad}` : `${Number(k.cantidad) < 0 ? '' : '+'}${k.cantidad}`} {k.unidad_medida}
                                                    </TableCell>
                                                    <TableCell>{k.conteo_envases_cerrados !== null && k.conteo_envases_cerrados !== undefined
                                                        ? `${k.conteo_envases_cerrados} envases${k.nombre_presentacion_snapshot ? ` × ${k.nombre_presentacion_snapshot} (${k.conteo_factor_base_snapshot} ${k.unidad_medida})` : ''} + ${k.conteo_sueltos_base} ${k.unidad_medida} sueltos`
                                                        : k.nombre_presentacion_snapshot
                                                            ? `${k.cantidad_presentaciones} × ${k.nombre_presentacion_snapshot} (${k.factor_base_snapshot} ${k.unidad_medida} por envase)`
                                                            : 'Unidad base'}</TableCell>
                                                    <TableCell className="text-right font-bold">{Number(k.stock_resultante ?? 0)}</TableCell>
                                                    <TableCell className="text-right">Bs {Number(k.costo_promedio_resultante ?? 0).toFixed(6)}</TableCell>
                                                    <TableCell className="text-right">Bs {Number(k.monto_total || 0).toFixed(2)}</TableCell>
                                                    <TableCell>
                                                        {k.elaboracion_id ? (
                                                            <VerElaboracion clave={k.elaboracion_id} entradaId={k.movimiento_origen_id ?? k.id} />
                                                        ) : <span>{k.motivo}</span>}
                                                        {k.nro_factura_compra ? ` (Fact. #${k.nro_factura_compra}${k.nro_autorizacion_cuf ? ` | Aut: ${k.nro_autorizacion_cuf}` : ''})` : ''}
                                                        {k.tipo === 'ajuste' && k.conteo_envases_cerrados != null && (
                                                            <div className="mt-1 text-slate-600">Responsable · {k.operador}</div>
                                                        )}
                                                        {k.tipo === 'compra' && (
                                                            <div className="mt-1 flex flex-wrap gap-1">
                                                                <Button type="button" size="sm" variant="outline" className="h-7 text-[10px]" onClick={() => {
                                                                    setCompraACorregir(k);
                                                                }}>Corregir digitación</Button>
                                                                <Adjuntos compraId={k.id} className="h-7 text-[10px]">
                                                                    Fotos de la compra #{k.id}
                                                                </Adjuntos>
                                                            </div>
                                                        )}
                                                    </TableCell>
                                                </FilaAdaptable>
                                            ))}
                                        </TableBody>
                                    </Table>
                                </div>
                            )}
                            {(historial.numero > 1 || historial.hayMas) && (
                                <nav aria-label="Páginas del Kardex" className="flex flex-wrap items-center justify-center gap-2">
                                    <Button type="button" variant="outline" size="sm" disabled={historial.numero === 1}
                                        onClick={historial.anterior}>Más recientes</Button>
                                    <span className="text-sm">Página {historial.numero}</span>
                                    <Button type="button" variant="outline" size="sm" disabled={!historial.hayMas}
                                        onClick={historial.siguiente}>Más antiguos</Button>
                                </nav>
                            )}
                        </section>

                        <button type="button" onClick={cerrarKardex}
                            className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-3 text-sm font-medium text-primary hover:bg-slate-50">
                            Contraer historial
                            <ChevronUp aria-hidden="true" className="size-5 shrink-0" />
                        </button>
                    </div>
                </div>
            </div>

            {insumoAEditar && (
                <FormularioEditarInsumo key={insumoAEditar.id || insumoAEditar.insumoId}
                    insumoAEditar={insumoAEditar} onClose={() => setInsumoAEditar(null)}
                    limpiarAlertas={limpiarAlertas} setMensaje={setMensaje} setError={setError} cargarTodo={() => cargarTodo?.(undefined, { mostrarCarga: false })}
                    opcionesUnidades={OPCIONES_UNIDADES_MEDIDA} />
            )}
            {insumoAEliminar && (
                <FormularioEliminarInsumo key={insumoAEliminar.id || insumoAEliminar.insumoId}
                    insumoAEliminar={insumoAEliminar} onClose={() => setInsumoAEliminar(null)}
                    limpiarAlertas={limpiarAlertas} setMensaje={setMensaje} setError={setError} cargarTodo={cargarTodo} />
            )}
            {compraACorregir && (
                <FormularioCorregirCompra key={compraACorregir.id}
                    compra={compraACorregir} onClose={() => setCompraACorregir(null)}
                    limpiarAlertas={limpiarAlertas} setMensaje={setMensaje} setError={setError} cargarTodo={recargarTrasCompra} />
            )}
        </div>
    );
}
