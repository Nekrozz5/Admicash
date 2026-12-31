'use client';

import { useState, useEffect, useEffectEvent, useRef } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { CajaProvider, useCaja } from './_context/CajaContext';
import CargaPanel from '@/components/CargaPanel';
import LoginCaja from './_components/LoginCaja';
import AperturaTurno from './_components/AperturaTurno';
import ModalCobro from './_components/ModalCobro';
import ModalModificadores from './_components/ModalModificadores';
import ModalArqueoCiego from './_components/ModalArqueoCiego';
import ModalMovimientosEfectivo from './_components/ModalMovimientosEfectivo';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { PasswordInput } from '@/components/ui/password-input';
import { LogoMarca } from '@/app/admin/_components/Marca';
import { estiloMarca } from '@/app/admin/_lib/marca';
import { 
    ShoppingCart, 
    ArrowDownCircle, 
    ArrowUpCircle, 
    Lock, 
    ReceiptText, 
    CheckCircle2, 
    AlertCircle, 
    X,
    Keyboard,
    Landmark,
    Briefcase,
    KeyRound
} from 'lucide-react';

function AyudaAtajos({ className }) {
    return (
        <div className={`flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 ${className}`}>
            <span><kbd>Ctrl+Mayús+1</kbd> Buscar</span>
            <span><kbd>Ctrl+Mayús+2</kbd> Carrito</span>
            <span><kbd>Ctrl+Mayús+3</kbd> Abrir cobro</span>
            <span><kbd>Esc</kbd> Cancelar cobro</span>
        </div>
    );
}

const ATAJOS_POS = new Map([
    ['Digit1', '[data-pos-buscar]'],
    ['Digit2', '[data-pos-carrito]'],
    ['Digit3', '[data-pos-abrir-cobro]']
]);

function CajaShell({ children }) {
    const pathname = usePathname();
    const {
        cargando,
        cajaAbierta,
        cajasFisicas,
        usuarios,
        usuarioActual,
        setUsuarioActual,
        configuracionNegocio,
        mensaje,
        setMensaje,
        error,
        setError,
        limpiarAlertas,
        confirmacionCierreCiego,
        mostrarModalCobro,
        origenFocoCobro,
        origenFocoModificadores,
        cerrarModalCobro,
        productoParaPersonalizar,
        cerrarModificadores,
        opcionesDeLectura,
        mostrarModalArqueo,
        abrirModalArqueo,
        cerrarModalArqueo,
        modalMovimientosConfig,
        abrirModalMovimientos,
        cerrarModalMovimientos,
        mostrarFormPin,
        setMostrarFormPin,
        pinActualCajero,
        setPinActualCajero,
        nuevoPinCajero,
        setNuevoPinCajero,
        handleCambiarMiPin,
        cerrarSesion,
        cargarDatos,
        handleConfirmarModificadores,
        handleVentaExitosa,
        handleCierreExitoso,
        handleMovimientoExitoso,
        handleTurnoAbierto,
        carrito,
        subtotalBrutoCarrito,
        posOcupado,
        ventasEnEspera,
        descuentoVenta,
        setDescuentoVenta,
        descuentoAplicadoNum,
        descuentoInvalido,
        totalCarrito
    } = useCaja();

    const [sidebarAbierto, setSidebarAbierto] = useState(false);
    const [atajosActivos, setAtajosActivos] = useState(true);
    const botonMenuPrincipalRef = useRef(null);
    const botonCerrarMenuRef = useRef(null);
    const mainContenedorRef = useRef(null);
    const dialogoOpciones = useRef(null);
    useEffect(() => {
        if (opcionesDeLectura) dialogoOpciones.current?.focus();
    }, [opcionesDeLectura, productoParaPersonalizar]);

    function cerrarSidebar() {
        setSidebarAbierto(false);
        requestAnimationFrame(() => botonMenuPrincipalRef.current?.focus());
    }

    useEffect(() => {
        if (sidebarAbierto) botonCerrarMenuRef.current?.focus();
    }, [sidebarAbierto]);

    const handleKeyDown = useEffectEvent((evento) => {
        if (evento.defaultPrevented || evento.isComposing || evento.keyCode === 229) return;
        const destino = evento.target instanceof Element ? evento.target : null;
        const pos = pathname === '/caja/pos' ? mainContenedorRef.current?.querySelector('[data-pos]') : null;
        const dialogoCobro = mostrarModalCobro
            ? mainContenedorRef.current?.querySelector('[data-pos-cobro-dialogo][open]')
            : null;
        const capturaBarras = destino?.closest('[data-captura-barras]');
        if (capturaBarras) return;
        const editando = destino?.closest('input:not([type="checkbox"]):not([type="radio"]):not([type="button"]), textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]');

        if (evento.repeat) {
            if ((evento.key === 'Escape' && (dialogoCobro?.contains(destino) || (sidebarAbierto && !editando))) ||
                (evento.key === 'Enter' && dialogoCobro?.contains(destino) && !destino?.closest('textarea, [contenteditable]')) ||
                (['Enter', ' '].includes(evento.key) && !editando && (pos?.contains(destino) || dialogoCobro?.contains(destino)))) {
                evento.preventDefault();
            }
            return;
        }

        const cancelar = evento.key === 'Escape' && !evento.ctrlKey && !evento.shiftKey && !evento.altKey && !evento.metaKey;
        const comando = evento.ctrlKey && evento.shiftKey && !evento.altKey && !evento.metaKey && !evento.getModifierState('AltGraph')
            ? ATAJOS_POS.get(evento.code)
            : null;
        if (!cancelar && (!comando || !atajosActivos || !pos || sidebarAbierto || ventasEnEspera.ocupado || editando)) return;

        const dialogosVisibles = Array.from(document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"]'))
            .filter((dialogo) => dialogo.getClientRects().length && !dialogo.closest('[hidden], [aria-hidden="true"]'));
        const capaAbierta = posOcupado || dialogosVisibles.length > 0;

        if (cancelar) {
            if (dialogoCobro) {
                if (!dialogoCobro.contains(destino)) return;
                evento.preventDefault();
                dialogoCobro.querySelector('[data-pos-cancelar-cobro]')?.click();
            } else if (pos && productoParaPersonalizar && !mostrarModalArqueo && !modalMovimientosConfig.isOpen &&
                dialogosVisibles.every((dialogo) => dialogo.closest('[data-pos-modificadores]'))) {
                evento.preventDefault();
                const origen = origenFocoModificadores.current;
                cerrarModificadores();
                if (opcionesDeLectura) return;
                requestAnimationFrame(() => {
                    if (!pos.isConnected || document.querySelector('dialog:modal')) return;
                    if (origen instanceof HTMLElement && origen !== document.body && origen.isConnected) origen.focus();
                    else pos.querySelector('[data-pos-buscar]')?.focus();
                });
            } else if (!capaAbierta && sidebarAbierto && !editando) {
                evento.preventDefault();
                cerrarSidebar();
            }
            return;
        }

        if (capaAbierta) return;
        const control = pos.querySelector(comando);
        if (!control || control.matches(':disabled, [aria-disabled="true"]') || control.closest('[inert]')) return;
        evento.preventDefault();
        if (evento.code === 'Digit3') control.click();
        else control.focus();
    });

    useEffect(() => {
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [pathname]);

    if (cargando) return <CargaPanel>Cargando módulo de caja...</CargaPanel>;

    // 1. Pantalla de inicio de sesión si no hay operador autenticado
    if (!usuarioActual) {
        return (
            <LoginCaja
                usuarios={usuarios}
                onLoginExitoso={async (usr, msg) => {
                    setUsuarioActual(usr);
                    setMensaje(msg);
                    await cargarDatos();
                }}
                onError={setError}
                onLimpiarAlertas={limpiarAlertas}
            />
        );
    }

    const esRutaPos = pathname === '/caja/pos' || pathname === '/caja';
    const esRutaMovimientos = pathname === '/caja/movimientos';

    return (
        <div
            className="operacion relative flex h-dvh flex-col"
            style={estiloMarca(configuracionNegocio)}
        >
            {/* BACKDROP SEMITRANSPARENTE */}
            {sidebarAbierto && (
                <div
                    onClick={cerrarSidebar}
                    className="fixed inset-0 bg-slate-950/50 backdrop-blur-xs z-40 transition-opacity duration-300"
                    aria-hidden="true"
                />
            )}

            <aside
                hidden={!sidebarAbierto}
                className="menu-caja fixed inset-y-0 left-0 z-50 w-80 max-w-[92vw] overflow-y-auto border-r border-slate-200 bg-white p-2 shadow-xl"
                aria-label="Menú principal de caja"
            >
                <div className="flex min-h-full flex-col">
                    <div className="mb-3 flex items-center gap-2 border-b p-3">
                        <LogoMarca valor={configuracionNegocio?.logo_url} />
                        <div className="min-w-0 flex-1">
                            <h2 className="truncate text-sm font-semibold">
                                {configuracionNegocio?.nombre_negocio || 'Módulo de Caja'}
                            </h2>
                            <p className="text-xs text-slate-600">
                                {cajaAbierta
                                    ? `Turno #${cajaAbierta.id} · ${cajaAbierta.caja_fisica_nombre || 'Caja Principal'}`
                                    : 'Sin turno abierto'}
                            </p>
                        </div>
                        <button type="button" ref={botonCerrarMenuRef} onClick={cerrarSidebar}
                            className="grid size-11 place-items-center rounded-xl hover:bg-slate-100" title="Cerrar menú (Esc)">
                            <X className="size-5" />
                        </button>
                    </div>

                    {/* Menú de Navegación Lateral y Acciones de Caja */}
                    <nav className="mb-6 space-y-1" aria-label="Opciones de caja">
                        <Link
                            href="/caja/pos" aria-current={esRutaPos ? "page" : undefined}
                            onClick={() => {
                                limpiarAlertas();
                                cerrarSidebar();
                            }}
                        >
                            <ShoppingCart className="size-5 shrink-0" />
                            <span className="truncate">1. Punto de Venta (Cobrar)</span>
                        </Link>

                        {cajaAbierta && (
                            <>
                                <button
                                    type="button"
                                    onClick={() => {
                                        cerrarSidebar();
                                        abrirModalMovimientos('ingreso');
                                    }}
                                >
                                    <ArrowDownCircle className="size-5 shrink-0" />
                                    <span className="truncate">2. Ingresar Efectivo / Sencillo</span>
                                </button>

                                <button
                                    type="button"
                                    onClick={() => {
                                        cerrarSidebar();
                                        abrirModalMovimientos('egreso');
                                    }}
                                >
                                    <ArrowUpCircle className="size-5 shrink-0" />
                                    <span className="truncate">3. Registrar Egreso</span>
                                </button>

                                <button
                                    type="button"
                                    onClick={() => {
                                        cerrarSidebar();
                                        abrirModalArqueo();
                                    }}
                                >
                                    <Lock className="size-5 shrink-0" />
                                    <span className="truncate">4. Cerrar Turno (Arqueo)</span>
                                </button>

                                <Link
                                    href="/caja/movimientos" aria-current={esRutaMovimientos ? "page" : undefined}
                                    onClick={() => {
                                        limpiarAlertas();
                                        cerrarSidebar();
                                    }}
                                >
                                    <ReceiptText className="size-5 shrink-0" />
                                    <span className="truncate">5. Historial del Turno</span>
                                </Link>
                            </>
                        )}
                    </nav>

                    {pathname === '/caja/pos' && cajaAbierta && (
                        <div className="mb-3 space-y-2 px-3 sm:hidden">
                            <p className="text-sm font-semibold">Atajos de venta</p>
                            <AyudaAtajos className="flex flex-col" />
                        </div>
                    )}

                    {/* Datos del operador */}
                    <div className="mt-auto border-t p-3">
                        <p className="truncate text-sm font-semibold">{usuarioActual.nombre}</p>
                        <p className="text-xs text-slate-600">
                            {usuarioActual.rol === 'propietario' ? 'Propietario(a)' : usuarioActual.rol === 'admin' ? 'Administrador' : usuarioActual.rol === 'developer' ? 'Desarrollador' : 'Cajero'}
                        </p>
                        <div className="flex gap-2 mt-2.5">
                            <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                className="h-11 flex-1 rounded-xl bg-slate-100 text-sm text-slate-700 hover:bg-slate-200"
                                aria-expanded={mostrarFormPin}
                                onClick={() => setMostrarFormPin(!mostrarFormPin)}
                            >
                                <KeyRound className="w-3 h-3" />
                                <span>Cambiar PIN</span>
                            </Button>
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-11 flex-1 rounded-xl text-sm hover:bg-rose-50 hover:text-rose-800"
                                onClick={() => {
                                    setSidebarAbierto(false);
                                    cerrarSesion();
                                }}
                            >
                                Salir
                            </Button>
                        </div>

                        {mostrarFormPin && (
                            <form onSubmit={handleCambiarMiPin} className="mt-3 flex flex-col gap-2">
                                <PasswordInput
                                    aria-label="PIN actual"
                                    placeholder="PIN actual"
                                    required
                                    value={pinActualCajero}
                                    onChange={(e) => setPinActualCajero(e.target.value)}
                                    className="h-11 rounded-xl bg-white text-base"
                                />
                                <PasswordInput
                                    aria-label="Nuevo PIN"
                                    placeholder="Nuevo PIN"
                                    required
                                    value={nuevoPinCajero}
                                    onChange={(e) => setNuevoPinCajero(e.target.value)}
                                    className="h-11 rounded-xl bg-white text-base"
                                />
                                {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
                                <Button type="submit" size="sm" className="accion-principal">
                                    Guardar PIN
                                </Button>
                            </form>
                        )}
                    </div>

                    <div className="space-y-2 px-3 pb-3 text-sm font-medium">
                        <Link href="/admin" className="flex min-h-11 items-center justify-center gap-2 rounded-xl border hover:bg-slate-50">
                            <Landmark className="size-4" /> Ir a Panel Admin
                        </Link>
                        <Link href="/" className="flex min-h-11 items-center justify-center rounded-xl text-primary hover:bg-slate-50">
                            Menú Principal
                        </Link>
                    </div>
                </div>
            </aside>

            {/* ÁREA PRINCIPAL DERECHA */}
            <main ref={mainContenedorRef} inert={sidebarAbierto} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
                {/* BARRA SUPERIOR LIMPIA CON BOTÓN DE MENÚ (3 LÍNEAS) */}
                <header className="marca-acento sticky top-0 z-30 border-b border-slate-200 bg-white px-3 py-2.5 sm:px-5">
                    <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                            <button
                                ref={botonMenuPrincipalRef}
                                type="button"
                                onClick={() => setSidebarAbierto(true)}
                                aria-expanded={sidebarAbierto}
                                aria-label="Abrir menú de navegación"
                                className="marca-secundaria marca-enlace inline-flex min-h-11 min-w-11 items-center justify-center gap-2 px-3 py-2 rounded-lg shadow-xs cursor-pointer shrink-0"
                                title="Abrir menú lateral (3 líneas)"
                            >
                                <span className="flex flex-col gap-1 w-4 h-3.5 justify-center items-center">
                                    <span className="w-4 h-0.5 bg-current rounded-full" />
                                    <span className="w-4 h-0.5 bg-current rounded-full" />
                                    <span className="w-4 h-0.5 bg-current rounded-full" />
                                </span>
                                <span className="text-xs font-semibold hidden sm:inline">Menú</span>
                            </button>

                            <div className="min-w-0">
                                <h1 className="truncate text-base font-semibold tracking-tight sm:text-lg">
                                    <span className="min-[380px]:hidden">{esRutaMovimientos ? 'Historial' : 'Caja'}</span>
                                    <span className="hidden min-[380px]:inline">{esRutaMovimientos ? 'Historial del turno' : 'Punto de venta'}</span>
                                </h1>
                                <p className="truncate text-xs text-slate-600">
                                    {configuracionNegocio?.nombre_negocio || 'Módulo de Caja'}
                                </p>
                            </div>
                        </div>

                        {/* Accesos e Indicadores Rápidos */}
                        <div className="flex items-center gap-2 shrink-0">
                            <div className="text-right text-xs text-slate-600">
                                <div className="flex items-center justify-end gap-2 font-semibold text-slate-800">
                                    <span className={cajaAbierta ? 'size-2 rounded-full bg-primary' : 'size-2 rounded-full bg-slate-400'} />
                                    <span className="max-w-[42vw] truncate">
                                        {cajaAbierta ? `Turno #${cajaAbierta.id} (${cajaAbierta.caja_fisica_nombre || 'Caja Principal'})` : 'Sin turno'}
                                    </span>
                                </div>
                                <p className="mt-1">
                                    {usuarioActual.sedeId ? 'Sede #' + usuarioActual.sedeId : 'Sede única'}
                                    {usuarioActual.deviceId && ' · Terminal #' + usuarioActual.deviceId}
                                </p>
                            </div>
                            <Button asChild variant="outline" size="sm" className="min-h-11 rounded-xl border-slate-300 px-3 text-sm text-slate-700 hover:bg-slate-100 hidden md:inline-flex">
                                <Link href="/admin">
                                    <Briefcase className="w-3.5 h-3.5 mr-1" />
                                    Panel Admin
                                </Link>
                            </Button>
                        </div>
                    </div>
                </header>

                <div className={`mx-auto w-full min-w-0 flex-1 p-3 sm:p-5 ${esRutaMovimientos ? 'max-w-6xl' : 'max-w-[1680px]'}`}>
                    {error && (
                        <div className="mb-4 flex items-center justify-between rounded-xl border border-red-200 bg-red-50 p-4 text-xs sm:text-sm text-red-800 shadow-xs">
                            <div className="flex items-center gap-2">
                                <AlertCircle className="w-5 h-5 text-red-600 shrink-0" />
                                <span className="font-semibold">Error:</span>
                                <span>{error}</span>
                            </div>
                            <Button variant="ghost" size="sm" onClick={limpiarAlertas} className="h-6 w-6 p-0 text-red-800 hover:bg-red-100 cursor-pointer">
                                <X className="w-3.5 h-3.5" />
                            </Button>
                        </div>
                    )}

                    {mensaje && (
                        <div role="status" className="aviso-exito flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                                <span>{mensaje}</span>
                            </div>
                            <Button variant="ghost" size="sm" onClick={() => setMensaje(null)} aria-label="Cerrar aviso" className="size-11 shrink-0 p-0 text-emerald-800 hover:bg-emerald-100 cursor-pointer">
                                <X className="w-3.5 h-3.5" />
                            </Button>
                        </div>
                    )}

                    {confirmacionCierreCiego && (
                        <Card className="mb-5 border-2 border-sky-500 bg-sky-50/50 shadow-sm">
                            <CardHeader className="pb-2">
                                <CardTitle className="text-base text-sky-950 flex items-center gap-2">
                                    <Lock className="w-4 h-4 text-sky-700" />
                                    <span>Comprobante de Cierre Ciego (Turno #{confirmacionCierreCiego.cajaId})</span>
                                </CardTitle>
                            </CardHeader>
                            <CardContent className="text-sm text-slate-700">
                                <p className="mb-1">
                                    Cerrado por: <strong>{confirmacionCierreCiego.cerradoPor}</strong> | Efectivo físico declarado: <strong className="text-slate-900 font-bold">Bs {Number(confirmacionCierreCiego.efectivoDeclarado || 0).toFixed(2)}</strong>
                                </p>
                                <p className="text-xs text-slate-500">
                                    El cálculo de diferencias fue enviado exclusivamente a Auditoría y al Panel de Administración.
                                </p>
                            </CardContent>
                        </Card>
                    )}

                    {!cajaAbierta ? (
                        <AperturaTurno
                            usuarioActual={usuarioActual}
                            cajasFisicas={cajasFisicas}
                            onTurnoAbierto={handleTurnoAbierto}
                            onError={setError}
                            onLimpiarAlertas={limpiarAlertas}
                        />
                    ) : (
                        children
                    )}

                    {pathname === '/caja/pos' && cajaAbierta && (
                        <div className="mt-2 flex flex-wrap items-center gap-x-4 px-1 text-xs text-slate-600">
                            <label className="inline-flex min-h-8 items-center gap-2 font-semibold">
                                <input type="checkbox" checked={atajosActivos} onChange={(evento) => setAtajosActivos(evento.target.checked)}
                                    aria-description="Ctrl+Mayús+1 buscar, 2 carrito, 3 abrir cobro. Escape para cancelar." />
                                <Keyboard className="size-4" /> Atajos de venta
                            </label>
                            <AyudaAtajos className="hidden sm:flex" />
                        </div>
                    )}
                    {/* MODALES GLOBALES DEL FLUJO DE CAJA */}
                    <ModalCobro
                        isOpen={mostrarModalCobro}
                        origenFoco={origenFocoCobro}
                        onClose={cerrarModalCobro}
                        cajaAbierta={cajaAbierta}
                        usuarioActual={usuarioActual}
                        configuracionNegocio={configuracionNegocio}
                        carrito={carrito}
                        subtotalBrutoCarrito={subtotalBrutoCarrito}
                        descuentoVenta={descuentoVenta}
                        setDescuentoVenta={setDescuentoVenta}
                        descuentoAplicadoNum={descuentoAplicadoNum}
                        descuentoInvalido={descuentoInvalido}
                        totalCarrito={totalCarrito}
                        onVentaExitosa={handleVentaExitosa}
                        onError={setError}
                        onLimpiarAlertas={limpiarAlertas}
                    />

                    <div data-pos-modificadores ref={dialogoOpciones} tabIndex={-1}
                        className={productoParaPersonalizar ? 'fixed inset-0 z-50' : undefined}
                        role={productoParaPersonalizar ? 'dialog' : undefined}
                        aria-label={productoParaPersonalizar ? 'Personalizar producto' : undefined}>
                        <ModalModificadores
                            producto={productoParaPersonalizar}
                            onClose={cerrarModificadores}
                            onConfirmar={handleConfirmarModificadores}
                            onError={setError}
                            onLimpiarAlertas={limpiarAlertas}
                        />
                    </div>

                    <ModalArqueoCiego
                        isOpen={mostrarModalArqueo}
                        isModal={true}
                        onClose={cerrarModalArqueo}
                        cajaAbierta={cajaAbierta}
                        usuarioActual={usuarioActual}
                        onCierreExitoso={handleCierreExitoso}
                        onError={setError}
                        onLimpiarAlertas={limpiarAlertas}
                    />

                    <ModalMovimientosEfectivo
                        isOpen={modalMovimientosConfig.isOpen}
                        isModal={true}
                        tipoInicial={modalMovimientosConfig.tipo}
                        onClose={cerrarModalMovimientos}
                        cajaAbierta={cajaAbierta}
                        usuarioActual={usuarioActual}
                        configuracionNegocio={configuracionNegocio}
                        onMovimientoExitoso={handleMovimientoExitoso}
                        onError={setError}
                        onLimpiarAlertas={limpiarAlertas}
                    />
                </div>
            </main>

        </div>
    );
}

export default function CajaLayout({ children }) {
    return (
        <CajaProvider>
            <CajaShell>{children}</CajaShell>
        </CajaProvider>
    );
}
