'use client';

import { useState, useMemo, useEffect, useRef } from 'react';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Search, ChevronDown, Rows3, LayoutGrid, Sparkles, Check, X, AlertTriangle, Calendar, Star } from 'lucide-react';
import { guardarFavoritos, leerFavoritos, normalizarIdFavorito } from '../_lib/favoritos';

// Al cobrar se desmonta el catálogo. Conservamos en esta pestaña solo las
// escrituras fallidas, separadas por negocio y operador, hasta que se guarden.
const favoritosPendientes = new Map();

function cargarFavoritos(clave) {
    const pendientes = favoritosPendientes.get(clave);
    if (pendientes) return pendientes;
    try {
        return { ids: leerFavoritos(clave), error: null };
    } catch {
        return { ids: [], error: 'lectura' };
    }
}

function persistirFavoritos(clave, ids) {
    try {
        guardarFavoritos(clave, ids);
        favoritosPendientes.delete(clave);
        return { ids, error: null };
    } catch {
        const pendientes = { ids, error: 'escritura' };
        favoritosPendientes.set(clave, pendientes);
        return pendientes;
    }
}

function obtenerEstadoVencimiento(fechaStr) {
    if (!fechaStr) return { estado: 'normal', dias: 999, clase: '', label: '' };
    try {
        const [y, m, d] = fechaStr.split('-').map(Number);
        const fecha = new Date(y, m - 1, d);
        const hoy = new Date();
        hoy.setHours(0, 0, 0, 0);
        const dias = Math.ceil((fecha.getTime() - hoy.getTime()) / (1000 * 60 * 60 * 24));
        if (dias < 0) {
            return { estado: 'vencido', dias, clase: 'bg-rose-100 text-rose-800 border-rose-300', label: 'Vencido' };
        }
        if (dias <= 30) {
            return { estado: 'proximo', dias, clase: 'bg-amber-100 text-amber-900 border-amber-300 font-bold', label: `${dias}d para vencer` };
        }
        return { estado: 'normal', dias, clase: 'bg-slate-100 text-slate-700 border-slate-200', label: `Vence ${fechaStr}` };
    } catch {
        return { estado: 'normal', dias: 999, clase: '', label: '' };
    }
}

export default function CatalogoProductos({
    productos = [],
    categorias = [],
    carrito = [],
    claveFavoritos,
    catalogoConfirmado,
    captura,
    onSeleccionarProducto
}) {
    const claveVista = claveFavoritos && `pos:vista:${claveFavoritos}`;
    const [compacta, setCompacta] = useState(false);

    useEffect(() => {
        if (!claveVista) return;
        try {
            setCompacta(localStorage.getItem(claveVista) === 'compacta');
        } catch {
            // La vista se puede cambiar incluso si el dispositivo bloquea el almacenamiento.
        }
    }, [claveVista]);

    function alternarVista() {
        setCompacta(!compacta);
        if (!claveVista) return;
        try {
            localStorage.setItem(claveVista, compacta ? 'estandar' : 'compacta');
        } catch {
            // La preferencia se mantiene en esta pantalla.
        }
    }

    const [busquedaPOS, setBusquedaPOS] = useState('');
    const [categoriasSeleccionadas, setCategoriasSeleccionadas] = useState([]);
    const [categoriasAbiertas, setCategoriasAbiertas] = useState(false);
    const [favoritos, setFavoritos] = useState(null);
    const [soloFavoritos, setSoloFavoritos] = useState(false);
    const filtroFavoritos = useRef(null);
    const favoritosCargados = Boolean(claveFavoritos && favoritos && favoritos.error !== 'lectura');

    useEffect(() => {
        if (claveFavoritos) setFavoritos(cargarFavoritos(claveFavoritos));
    }, [claveFavoritos]);

    const idsFavoritos = useMemo(() => new Set(favoritos?.ids), [favoritos]);
    const idsActivos = useMemo(() => new Set(productos.map(p => normalizarIdFavorito(p.id))), [productos]);

    useEffect(() => {
        if (!favoritosCargados || !catalogoConfirmado) return;
        const depurados = favoritos.ids.filter(id => idsActivos.has(id));
        if (depurados.length !== favoritos.ids.length) {
            setFavoritos(persistirFavoritos(claveFavoritos, depurados));
        }
    }, [catalogoConfirmado, claveFavoritos, favoritos, favoritosCargados, idsActivos]);

    function alternarFavorito(id, marcado) {
        if (!favoritosCargados || !idsActivos.has(id)) return;
        const ids = marcado ? favoritos.ids.filter(actual => actual !== id) : [...favoritos.ids, id];
        if (soloFavoritos && marcado) filtroFavoritos.current?.focus();
        setFavoritos(persistirFavoritos(claveFavoritos, ids));
    }

    function toggleFiltroCategoria(nombreCat) {
        const nomLower = nombreCat.toLowerCase();
        setCategoriasSeleccionadas((prev) => {
            const existe = prev.some((c) => c.toLowerCase() === nomLower);
            if (existe) {
                return prev.filter((c) => c.toLowerCase() !== nomLower);
            } else {
                return [...prev, nombreCat];
            }
        });
    }

    function resetearFiltroCategorias() {
        setCategoriasSeleccionadas([]);
    }

    const listaCategoriasDisponibles = useMemo(() => {
        const catsMap = new Map();
        (categorias || []).forEach((c) => {
            if (c.nombre && c.nombre.trim()) {
                const nomLimpio = c.nombre.trim();
                catsMap.set(nomLimpio.toLowerCase(), nomLimpio);
            }
        });
        (productos || []).forEach((p) => {
            if (p.categoria && typeof p.categoria === 'string') {
                p.categoria.split(',').forEach((c) => {
                    const nomLimpio = c.trim();
                    if (nomLimpio && nomLimpio.toLowerCase() !== 'todas') {
                        if (!catsMap.has(nomLimpio.toLowerCase())) {
                            catsMap.set(nomLimpio.toLowerCase(), nomLimpio);
                        }
                    }
                });
            }
        });
        return Array.from(catsMap.values()).sort((a, b) => a.localeCompare(b));
    }, [categorias, productos]);

    const productosSinCategoria = useMemo(() => {
        return productos.filter((p) => !p.categoria || p.categoria.trim() === '');
    }, [productos]);

    const productosFiltrados = useMemo(() => {
        return productos.filter((p) => {
            // Si es un combo con vigencia y no está vigente, no mostrarlo en el mostrador del POS
            if (p.tipo_inventario === 'combo' && p.esta_vigente === false) {
                return false;
            }

            if (soloFavoritos && !idsFavoritos.has(normalizarIdFavorito(p.id))) return false;

            if (busquedaPOS.trim()) {
                const termino = busquedaPOS.toLowerCase();
                const coincideNombre = (p.nombre || '').toLowerCase().includes(termino);
                const coincideCat = (p.categoria || '').toLowerCase().includes(termino);
                if (!coincideNombre && !coincideCat) return false;
            }

            if (categoriasSeleccionadas.length === 0) return true;
            const catsProd = (p.categoria || '')
                .split(',')
                .map((c) => c.trim().toLowerCase())
                .filter(Boolean);

            return categoriasSeleccionadas.some((catSel) => {
                const catSelLower = catSel.toLowerCase();
                if (catSelLower === 'sin categoría' || catSelLower === 'sin categoria') {
                    return catsProd.length === 0;
                }
                return catsProd.includes(catSelLower);
            });
        });
    }, [productos, busquedaPOS, categoriasSeleccionadas, idsFavoritos, soloFavoritos]);

    function contarProductosEnCategoria(catNombre) {
        const catLower = catNombre.toLowerCase();
        return productos.filter((p) => {
            const cats = (p.categoria || '').split(',').map((c) => c.trim().toLowerCase());
            return cats.includes(catLower);
        }).length;
    }

    const cantidadesEnCarritoMap = useMemo(() => {
        const mapa = new Map();
        (carrito || []).forEach((item) => {
            if (item && item.productoId) {
                const actual = mapa.get(item.productoId) || 0;
                mapa.set(item.productoId, actual + (Number(item.cantidad) || 0));
            }
        });
        return mapa;
    }, [carrito]);

    return (
        <Card className="border-0 bg-transparent shadow-none">
            <CardHeader className="gap-3 p-0 pb-3">
                <div className="flex items-center justify-between gap-2">
                    <CardTitle className="text-lg font-semibold tracking-tight">Catálogo de Productos</CardTitle>
                    <div className="flex shrink-0 items-center gap-2">
                        <span className="text-xs text-slate-600">{productosFiltrados.length} de {productos.length}</span>
                        <button type="button" onClick={alternarVista} aria-pressed={compacta} aria-label="Vista compacta"
                            title={compacta ? 'Usar vista estándar' : 'Usar vista compacta'}
                            className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-xl border bg-white px-2 text-sm text-slate-700 aria-pressed:border-primary aria-pressed:bg-teal-50 aria-pressed:text-teal-900">
                            <Rows3 className="size-5" aria-hidden="true" /><span className="hidden sm:inline">Compacta</span>
                        </button>
                    </div>
                </div>
                <div className="grid items-start gap-2 sm:grid-cols-2">
                    <div className="relative min-w-0">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <Input
                            data-pos-buscar
                            type="text"
                            aria-label="Buscar producto"
                            placeholder="Buscar producto..."
                            value={busquedaPOS}
                            onChange={(e) => setBusquedaPOS(e.target.value)}
                            className="h-11 rounded-xl bg-white pl-9 pr-9 text-base"
                        />
                        {busquedaPOS && (
                            <button
                                type="button"
                                onClick={() => setBusquedaPOS('')}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-1 rounded-full text-xs min-h-[28px] min-w-[28px] flex items-center justify-center transition-colors"
                                title="Limpiar búsqueda"
                            >
                                <X className="w-3.5 h-3.5" />
                            </button>
                        )}
                    </div>
                    {captura}
                </div>
            </CardHeader>
            <CardContent className="p-0">
                <div className="mb-3 flex flex-wrap items-center gap-1.5 sm:mb-4 sm:gap-2">
                    {claveFavoritos && (
                        <>
                            <Button
                                ref={filtroFavoritos}
                                type="button"
                                variant={soloFavoritos ? 'default' : 'outline'}
                                aria-pressed={soloFavoritos}
                                disabled={!favoritosCargados}
                                onClick={() => setSoloFavoritos(activo => !activo)}
                                className="min-h-11 grow gap-1 rounded-xl px-2 text-[13px] sm:grow-0 sm:gap-2 sm:px-3.5 sm:text-sm"
                            >
                                <Star aria-hidden="true" className={soloFavoritos ? 'fill-current' : ''} />
                                Favoritos
                            </Button>
                            {!favoritos && <p role="status" className="text-sm text-slate-600">Cargando favoritos…</p>}
                            {favoritos?.error && (
                                <>
                                    <p role="status" className="text-sm text-amber-800">
                                        {favoritos.error === 'lectura'
                                            ? 'No se pudieron cargar tus favoritos de este navegador. Puedes seguir vendiendo.'
                                            : 'No se guardaron tus favoritos en este navegador. Los cambios pueden perderse al salir.'}
                                    </p>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        className="min-h-[44px]"
                                        onClick={() => setFavoritos(favoritos.error === 'lectura'
                                            ? cargarFavoritos(claveFavoritos)
                                            : persistirFavoritos(claveFavoritos, favoritos.ids))}
                                    >
                                        Reintentar favoritos
                                    </Button>
                                </>
                            )}
                        </>
                    )}
                    {(listaCategoriasDisponibles.length > 0 || productosSinCategoria.length > 0) && (
                        <div role="group" aria-label="Categorías" className="contents">
                            <Button
                                type="button"
                                variant={categoriasSeleccionadas.length === 0 ? "default" : "outline"}
                                size="sm"
                                onClick={resetearFiltroCategorias}
                                aria-label={categoriasSeleccionadas.length ? 'Restablecer a todas' : undefined}
                                aria-pressed={categoriasSeleccionadas.length === 0}
                                className={`min-h-11 h-auto max-w-full whitespace-normal break-words grow px-2 rounded-xl text-[13px] sm:grow-0 sm:px-3.5 sm:text-sm font-medium transition-all flex items-center gap-1.5 ${
                                    categoriasSeleccionadas.length === 0
                                        ? 'bg-primary hover:bg-teal-800 text-white'
                                        : 'bg-white hover:bg-slate-100 text-slate-700 border-slate-300'
                                }`}
                            >
                                <LayoutGrid className="hidden size-3.5 sm:block" />
                                <span>Todas<span className="hidden sm:inline"> ({productos.length})</span></span>
                            </Button>

                            <Button
                                type="button"
                                variant="outline"
                                aria-expanded={categoriasAbiertas}
                                aria-controls="categorias-pos"
                                onClick={() => setCategoriasAbiertas(abiertas => !abiertas)}
                                className="min-h-11 grow gap-1 rounded-xl px-2 text-[13px] sm:hidden"
                            >
                                Categorías
                                {categoriasSeleccionadas.length > 0 && (
                                    <span className="rounded-full bg-primary px-1.5 text-xs text-white">
                                        {categoriasSeleccionadas.length}
                                    </span>
                                )}
                                <ChevronDown aria-hidden="true" className={categoriasAbiertas ? 'rotate-180' : ''} />
                            </Button>

                            <div id="categorias-pos" className={`${categoriasAbiertas ? 'panel-desplegable flex' : 'hidden'} w-full flex-wrap gap-1.5 sm:contents`}>
                                {listaCategoriasDisponibles.map((catNombre) => {
                                    const estaSeleccionada = categoriasSeleccionadas.some(
                                        (c) => c.toLowerCase() === catNombre.toLowerCase()
                                    );
                                    const cantidadEnCat = contarProductosEnCategoria(catNombre);

                                    return (
                                        <Button
                                            key={catNombre}
                                            type="button"
                                            aria-pressed={estaSeleccionada}
                                            variant={estaSeleccionada ? "default" : "outline"}
                                            size="sm"
                                            onClick={() => toggleFiltroCategoria(catNombre)}
                                            className={`min-h-11 h-auto max-w-full whitespace-normal break-words px-3.5 rounded-xl text-sm font-medium transition-all flex items-center gap-1.5 ${
                                                estaSeleccionada
                                                    ? 'bg-primary hover:bg-teal-800 text-white'
                                                    : 'bg-white hover:bg-slate-100 text-slate-700 border-slate-300'
                                            }`}
                                        >
                                            {estaSeleccionada && <Check className="w-3.5 h-3.5 text-white" />}
                                            <span>{catNombre}</span>
                                            <span className={`text-[11px] px-1.5 py-0.5 rounded-full ${
                                                estaSeleccionada ? 'bg-teal-800 text-white' : 'bg-slate-100 text-slate-600'
                                            }`}>
                                                {cantidadEnCat}
                                            </span>
                                        </Button>
                                    );
                                })}

                                {productosSinCategoria.length > 0 && (() => {
                                    const estaSeleccionada = categoriasSeleccionadas.some(
                                        (c) => c.toLowerCase() === 'sin categoría' || c.toLowerCase() === 'sin categoria'
                                    );
                                    return (
                                        <Button
                                            type="button"
                                            aria-pressed={estaSeleccionada}
                                            variant={estaSeleccionada ? "default" : "outline"}
                                            size="sm"
                                            onClick={() => toggleFiltroCategoria('Sin categoría')}
                                            className={`min-h-11 h-auto max-w-full whitespace-normal break-words px-3.5 rounded-xl text-sm font-medium transition-all flex items-center gap-1.5 ${
                                                estaSeleccionada
                                                    ? 'bg-primary hover:bg-teal-800 text-white'
                                                    : 'bg-white hover:bg-slate-100 text-slate-600 border-slate-300'
                                            }`}
                                        >
                                            {estaSeleccionada && <Check className="w-3.5 h-3.5 text-white" />}
                                            <span>Sin categoría</span>
                                            <span className={`text-[11px] px-1.5 py-0.5 rounded-full ${
                                                estaSeleccionada ? 'bg-teal-800 text-white' : 'bg-slate-100 text-slate-600'
                                            }`}>
                                                {productosSinCategoria.length}
                                            </span>
                                        </Button>
                                    );
                                })()}
                            </div>
                        </div>
                    )}
                </div>

                {productos.length === 0 && !soloFavoritos ? (
                    <div className="text-center py-12 px-4 rounded-xl border-2 border-dashed border-slate-200 bg-slate-50">
                        <p className="text-slate-500 text-sm">No hay productos registrados. Créalos desde el Panel Admin.</p>
                    </div>
                ) : productosFiltrados.length === 0 ? (
                    <div className="text-center py-10 px-4 rounded-xl border-2 border-dashed border-slate-200 bg-slate-50">
                        <p className="text-slate-600 text-sm mb-3">
                            {soloFavoritos
                                ? idsFavoritos.size === 0
                                    ? 'Aún no tienes productos favoritos.'
                                    : 'No hay favoritos que coincidan con los filtros actuales.'
                                : busquedaPOS
                                ? <>No hay productos que coincidan con &ldquo;<strong>{busquedaPOS}</strong>&rdquo;.</>
                                : 'No hay productos registrados que coincidan con las categorías seleccionadas.'}
                        </p>
                        <Button
                            type="button"
                            variant="secondary"
                            onClick={() => {
                                setBusquedaPOS('');
                                resetearFiltroCategorias();
                                setSoloFavoritos(false);
                            }}
                            className="min-h-[44px] px-4 font-semibold text-xs"
                        >
                            Mostrar todos los productos
                        </Button>
                    </div>
                ) : (
                    <div className="pb-2">
                        <div className={compacta
                            ? 'grid grid-cols-2 gap-1.5 min-[430px]:grid-cols-[repeat(auto-fill,minmax(8rem,1fr))]'
                            : 'grid grid-cols-2 min-[510px]:grid-cols-[repeat(auto-fill,minmax(9.75rem,1fr))] gap-2.5 sm:gap-3'}>
                            {productosFiltrados.map((p) => {
                                const cantidadEnCarrito = cantidadesEnCarritoMap.get(p.id) || 0;
                                const esLibre = p.tipo_inventario === 'libre' || p.unidades_disponibles === null || p.unidades_disponibles === Infinity;
                                const disponiblesRestantes = esLibre ? Infinity : Math.max(0, p.unidades_disponibles - cantidadEnCarrito);
                                const sinStock = !esLibre && disponiblesRestantes <= 0;
                                const tieneModificadores = p.grupos_modificadores && p.grupos_modificadores.length > 0;
                                const idFavorito = normalizarIdFavorito(p.id);
                                const esFavorito = idsFavoritos.has(idFavorito);

                                return (
                                    <div key={p.id} className="relative flex min-w-0 flex-col">
                                        <div
                                            role="button"
                                            aria-label={p.nombre}
                                            aria-disabled={sinStock}
                                            tabIndex={sinStock ? -1 : 0}
                                            onClick={() => !sinStock && onSeleccionarProducto && onSeleccionarProducto(p)}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter' || e.key === ' ') {
                                                    e.preventDefault();
                                                    if (!e.repeat && !e.nativeEvent.isComposing && e.keyCode !== 229 && !sinStock) {
                                                        onSeleccionarProducto?.(p);
                                                    }
                                                }
                                            }}
                                            className={`relative flex flex-1 select-none flex-col justify-between border text-left transition-colors ${compacta
                                                ? 'min-h-[92px] rounded-xl p-2'
                                                : 'min-h-[132px] rounded-2xl p-3 sm:p-3.5'} ${
                                                sinStock
                                                    ? 'cursor-not-allowed border-slate-200 bg-slate-50'
                                                    : cantidadEnCarrito > 0
                                                        ? 'cursor-pointer border-primary bg-[#e8f8f5] hover:border-teal-900'
                                                        : 'cursor-pointer border-slate-200 bg-white hover:border-primary hover:bg-teal-50/60'
                                            }`}
                                        >
                                            <div className="w-full pointer-events-none">
                                                <div hidden={compacta} className="mb-1.5 truncate pr-8 text-xs text-slate-600">
                                                    {p.categoria?.trim() || 'Sin categoría'}
                                                </div>
                                                <div className={compacta ? 'min-h-9 break-words pr-9 text-sm font-semibold leading-tight' : 'line-clamp-2 break-words text-[15px] font-semibold leading-snug'}>
                                                    {p.nombre}
                                                </div>
                                                {tieneModificadores && (
                                                    <div className="mt-1">
                                                        <Badge variant="outline" className="text-xs text-teal-700 bg-teal-50 border-teal-200 font-semibold px-1.5 py-0 inline-flex items-center gap-1">
                                                            <Sparkles className="w-2.5 h-2.5 text-teal-600" />
                                                            <span>Con opciones</span>
                                                        </Badge>
                                                    </div>
                                                )}

                                                {p.fecha_vencimiento && (() => {
                                                    const estadoV = obtenerEstadoVencimiento(p.fecha_vencimiento);
                                                    return (
                                                        <div className="mt-1">
                                                            <Badge
                                                                variant="outline"
                                                                className={`max-w-full flex-wrap whitespace-normal break-words text-xs font-semibold px-1.5 py-0 inline-flex items-center gap-1 ${
                                                                    estadoV.estado === 'proximo'
                                                                        ? 'bg-amber-100 text-amber-900 border-amber-300 font-bold'
                                                                        : estadoV.estado === 'vencido'
                                                                            ? 'bg-rose-100 text-rose-800 border-rose-300 font-bold'
                                                                            : 'bg-slate-50 text-slate-700 border-slate-200'
                                                                }`}
                                                            >
                                                                <Calendar className="w-2.5 h-2.5" />
                                                                <span>Vencimiento informativo: {p.fecha_vencimiento}</span>
                                                                {(estadoV.estado === 'proximo' || estadoV.estado === 'vencido') && (
                                                                    <span className="font-bold underline ml-0.5">({estadoV.label})</span>
                                                                )}
                                                            </Badge>
                                                        </div>
                                                    );
                                                })()}
                                            </div>

                                            <div className={compacta ? 'mt-1' : 'mt-3'}>
                                                <div className="flex flex-wrap items-center justify-between gap-1">
                                                    <span className="break-all text-base font-semibold tabular-nums text-primary">
                                                        Bs {Number(p.precio).toFixed(2)}
                                                    </span>
                                                    {cantidadEnCarrito > 0 && (
                                                        <span key={cantidadEnCarrito} className="cantidad-en-pedido rounded-lg bg-primary px-1.5 py-1 text-xs font-semibold text-white">
                                                            ×{cantidadEnCarrito}<span className="sr-only"> en pedido</span>
                                                        </span>
                                                    )}
                                                </div>
                                                <div className="mt-1 break-words text-xs">
                                                    {esLibre ? (
                                                        <span className="text-slate-600">{p.tipo_inventario === 'libre' ? 'Disponible (Libre)' : 'Disponible'}</span>
                                                    ) : sinStock ? (
                                                        <span className="text-rose-600 font-medium flex items-center gap-1">
                                                            <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-500" />
                                                            <span>{p.insumo_limitante || 'Sin stock disponible'}</span>
                                                        </span>
                                                    ) : (
                                                        <span className="text-slate-600">
                                                            Disponible: <strong className="text-slate-800 font-semibold">{disponiblesRestantes}</strong>
                                                            {p.tipo_inventario === 'combo' && Number(p.limite_maximo_activo) === 1 && (
                                                                <span className="text-teal-700 ml-1">
                                                                    ({p.limite_unidades_restante} rest.)
                                                                </span>
                                                            )}
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                        {favoritosCargados && idFavorito && (
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                size="icon"
                                                className="absolute right-0.5 top-0.5 size-11 text-slate-500 aria-pressed:text-amber-800"
                                                aria-label={`Favorito: ${p.nombre}`}
                                                aria-pressed={esFavorito}
                                                title={esFavorito ? 'Quitar de favoritos' : 'Marcar como favorito'}
                                                onClick={() => alternarFavorito(idFavorito, esFavorito)}
                                            >
                                                <Star aria-hidden="true" className={esFavorito ? 'fill-amber-300' : ''} />
                                            </Button>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}
            </CardContent>
        </Card>
    );
}
