'use client';

import { useRef } from 'react';
import { Store } from 'lucide-react';
import { useCajaContext } from '../_context/CajaContext';
import CatalogoProductos from '../_components/CatalogoProductos';
import Barras from '../_components/Barras';
import CarritoVenta from '../_components/CarritoVenta';
import AperturaTurno from '../_components/AperturaTurno';
import VentasEnEspera from '../_components/VentasEnEspera';
import Mesas from '../_components/Mesas';
import Retiro from '../_components/Retiro';

export default function PosPage() {
    const catalogoRef = useRef(null);
    const {
        cajaAbierta,
        usuarioActual,
        cajasFisicas,
        handleTurnoAbierto,
        setError,
        limpiarAlertas,
        productos,
        catalogoConfirmado,
        claveFavoritos,
        categorias,
        carrito,
        handleSeleccionarProducto,
        cambiarCantidad,
        handleInputCantidad,
        finalizarEdicionCantidad,
        eliminarDelCarrito,
        vaciarCarrito,
        subtotalBrutoCarrito,
        descuentoAplicadoNum,
        descuentoInvalido,
        totalCarrito,
        abrirModalCobro,
        ultimoTicket,
        ambitoTicket,
        conectado,
        ventasEnEspera,
        posOcupado,
        marcarIntentoOriginal
    } = useCajaContext();

    if (!cajaAbierta) {
        return (
            <div className="space-y-4">
                <AperturaTurno
                    usuarioActual={usuarioActual}
                    cajasFisicas={cajasFisicas}
                    onTurnoAbierto={handleTurnoAbierto}
                    onError={setError}
                    onLimpiarAlertas={limpiarAlertas}
                />
            </div>
        );
    }

    return (
        <div data-pos className="venta grid items-start gap-4">
            <section ref={catalogoRef} tabIndex={-1} className="min-w-0 scroll-mt-20 space-y-3" aria-label="Productos y pedidos">
                {ambitoTicket && ['user', 'admin', 'propietario'].includes(usuarioActual.rol) && (
                    <div key={ambitoTicket} className="canales-venta flex flex-wrap items-center gap-1">
                        <span className="hidden min-h-11 items-center gap-2 rounded-xl bg-[#dff3f1] px-4 text-sm font-semibold text-teal-900 sm:inline-flex">
                            <Store className="size-4" /> Mostrador
                        </span>
                        <Mesas />
                        <Retiro />
                    </div>
                )}
                <div className="min-w-0" inert={ventasEnEspera.ocupado || posOcupado}>
                    <CatalogoProductos
                        key={claveFavoritos}
                        claveFavoritos={claveFavoritos}
                        catalogoConfirmado={catalogoConfirmado}
                        captura={<Barras key={ambitoTicket} />}
                        productos={productos}
                        categorias={categorias}
                        carrito={carrito}
                        onSeleccionarProducto={handleSeleccionarProducto}
                    />
                </div>
            </section>

            <div className="pedido min-w-0">
                <CarritoVenta
                    key={ambitoTicket}
                    carrito={carrito}
                    productos={productos}
                    cambiarCantidad={cambiarCantidad}
                    handleInputCantidad={handleInputCantidad}
                    finalizarEdicionCantidad={finalizarEdicionCantidad}
                    eliminarDelCarrito={eliminarDelCarrito}
                    vaciarCarrito={vaciarCarrito}
                    subtotalBrutoCarrito={subtotalBrutoCarrito}
                    descuentoAplicadoNum={descuentoAplicadoNum}
                    descuentoInvalido={descuentoInvalido}
                    totalCarrito={totalCarrito}
                    onAbrirCobro={abrirModalCobro}
                    onVolverCatalogo={() => {
                        catalogoRef.current?.focus({ preventScroll: true });
                        catalogoRef.current?.scrollIntoView({ block: 'start' });
                    }}
                    bloqueado={ventasEnEspera.ocupado || posOcupado ||
                        Boolean(ventasEnEspera.activo?.perdido || ventasEnEspera.activo?.cobrado)}
                    pedidoRecuperado={ventasEnEspera.activo}
                    accionesEspera={<VentasEnEspera
                        key={ambitoTicket}
                        espera={ventasEnEspera}
                        productos={productos}
                        carritoOcupado={carrito.length > 0}
                        posOcupado={posOcupado}
                    />}
                    ultimoTicket={ultimoTicket}
                    conectado={conectado}
                    cajaId={cajaAbierta.id}
                    marcarIntentoOriginal={marcarIntentoOriginal}
                />
            </div>
        </div>
    );
}
