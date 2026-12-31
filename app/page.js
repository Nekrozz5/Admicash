'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { ArrowRight, ChartNoAxesCombined, ShoppingBasket } from 'lucide-react';
import Acceso from '@/components/Acceso';
import { LogoMarca } from './admin/_components/Marca';
import { estiloMarca, MARCA_PREDETERMINADA } from './admin/_lib/marca';

function Area({ href, titulo, descripcion, acceso, icono: Icono, caja }) {
    return (
        <section className="panel-acceso group relative flex flex-col items-start p-4 sm:p-8">
            <div className={`mb-3 flex size-11 items-center justify-center rounded-xl sm:mb-5 sm:size-14 sm:rounded-2xl ${caja ? 'bg-[#e0f6f3] text-primary' : 'bg-[#ebf0f7] text-[#315574]'}`}>
                <Icono aria-hidden="true" className="size-6 sm:size-7" strokeWidth={1.8} />
            </div>
            <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">{titulo}</h2>
            <p className="mb-4 mt-1 flex-1 text-sm leading-relaxed text-slate-600 sm:mb-6 sm:mt-2 sm:text-[15px]">{descripcion}</p>
            <Link href={href} className={`${caja ? 'marca-primaria' : 'marca-secundaria'} inline-flex min-h-12 w-full items-center justify-between gap-2 rounded-xl px-5 text-sm font-semibold before:absolute before:inset-0 before:rounded-2xl`}>
                {acceso}
                <ArrowRight className="size-5 motion-safe:transition-transform motion-safe:group-hover:translate-x-1" />
            </Link>
        </section>
    );
}

export default function HomePage() {
    const [estado, setEstado] = useState('cargando');
    const [config, setConfig] = useState(null);
    const [intento, setIntento] = useState(0);

    useEffect(() => {
        const peticion = new AbortController();
        async function cargarConfiguracion() {
            try {
                const res = await fetch('/api/caja', { cache: 'no-store', signal: peticion.signal });
                if (!res.ok) throw new Error('Configuración no disponible.');
                const data = await res.json();
                setConfig(data.configuracionNegocio ?? null);
                setEstado('listo');
            } catch {
                if (!peticion.signal.aborted) setEstado('error');
            }
        }
        cargarConfiguracion();
        return () => peticion.abort();
    }, [intento]);

    const marca = estiloMarca(config);
    // El inicio comparte el color de las acciones de caja salvo si el negocio eligió otro.
    if (marca['--brand-primary'] === MARCA_PREDETERMINADA.color_primario) {
        marca['--brand-primary'] = 'var(--primary)';
        marca['--brand-on-primary'] = 'var(--primary-foreground)';
    }

    return (
        <Acceso inicio style={marca}>
            {estado === 'cargando' ? (
                <p role="status" className="text-slate-600">Cargando sistema...</p>
            ) : (
                <div className="w-full max-w-[790px] sm:pb-12">
                    <div className="mb-5 text-center sm:mb-10">
                        <div className="mb-3 flex justify-center">
                            <LogoMarca valor={config?.logo_url} />
                        </div>
                        <h1 className="break-words text-2xl font-semibold leading-tight tracking-tight sm:text-4xl">
                            {config?.nombre_negocio || 'Sistema POS'}
                        </h1>
                        <p className="mt-2 text-sm text-slate-600 sm:text-base">Elige un área para empezar</p>
                    </div>
                    <div className="grid gap-4 sm:grid-cols-2 sm:gap-6">
                        <Area caja href="/caja" icono={ShoppingBasket} titulo="Caja" acceso="Ir a Caja (Ventas)"
                            descripcion="Abre tu turno, registra pedidos y cobra." />
                        <Area href="/admin" icono={ChartNoAxesCombined} titulo="Administración" acceso="Panel de Administración"
                            descripcion="Revisa ventas, inventario y personal." />
                    </div>
                    {estado === 'error' && (
                        <div className="mt-6 rounded-xl bg-amber-50 p-4 text-center text-sm text-amber-900">
                            <p role="alert">No se pudo cargar la identidad del negocio.</p>
                            <button type="button" className="min-h-11 font-semibold underline" onClick={() => {
                                setEstado('cargando');
                                setIntento(i => i + 1);
                            }}>Reintentar carga</button>
                        </div>
                    )}
                </div>
            )}
        </Acceso>
    );
}
