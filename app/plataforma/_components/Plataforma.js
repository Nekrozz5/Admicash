'use client';

import { useEffect, useRef, useState } from 'react';
import { Building2, LogOut, ShieldCheck } from 'lucide-react';
import { cerrarSesionPlataforma } from '@/server/actions/identidad-plataforma.actions';
import { avisarCierre, ejecutar, enlace } from '../_lib/plataforma';
import Acceso from './Acceso';
import Seguridad from './Seguridad';
import NegociosTitular from './NegociosTitular';
import DemoTitular, { confirmarSalidaDemo } from './DemoTitular';

const navegacion = {
    negocios: ['Negocios', Building2],
    seguridad: ['Seguridad', ShieldCheck]
};

export default function Plataforma({ csrf: csrfInicial, fallo, vista, mostrarDemo }) {
    const [csrf] = useState(csrfInicial);
    const [bloqueada, bloquear] = useState(false);
    const [listo, setListo] = useState(false);
    const [resultadoDemo, setResultadoDemo] = useState(null);
    const [cierre, setCierre] = useState('');
    const ocupado = Boolean(cierre);
    const [error, setError] = useState('');
    const raiz = useRef(null);
    const actividad = useRef(0);

    useEffect(() => {
        const nodo = raiz.current;
        if (!nodo) return;
        // Ocultar también antes de que el navegador congele la página en el historial.
        function ocultar() { nodo.hidden = true; }
        function volver(event) { if (event.persisted) window.location.reload(); }
        function visibilidad() {
            if (document.hidden) ocultar();
            else if (nodo.hidden) window.location.reload();
        }
        window.addEventListener('pagehide', ocultar);
        window.addEventListener('pageshow', volver);
        let canal, reloj;
        if (csrf) {
            setListo(true);
            document.addEventListener('visibilitychange', visibilidad);
            if ('BroadcastChannel' in window) {
                canal = new BroadcastChannel('admicash-sesion');
                canal.onmessage = () => bloquear(true);
            }
            // No renovar la sesión en segundo plano. El servidor sigue
            // comprobando tanto la inactividad como el límite absoluto.
            actividad.current = Date.now();
            function comprobarInactividad() {
                const restante = 15 * 60 * 1000 - (Date.now() - actividad.current);
                if (restante <= 0) bloquear(true);
                else reloj = setTimeout(comprobarInactividad, restante);
            }
            comprobarInactividad();
        }
        return () => {
            canal?.close();
            clearTimeout(reloj);
            document.removeEventListener('visibilitychange', visibilidad);
            window.removeEventListener('pagehide', ocultar);
            window.removeEventListener('pageshow', volver);
        };
    }, [csrf]);

    async function terminar(accion, datos = {}) {
        if (mostrarDemo) {
            setCierre('comprobando');
            if (!await confirmarSalidaDemo(csrf, setResultadoDemo)) {
                setCierre('');
                return;
            }
            setResultadoDemo(null);
        }
        setCierre('cerrando');
        const res = await ejecutar(accion, { ...datos, csrf });
        if (res.ok) {
            avisarCierre();
            bloquear(true);
            window.location.replace('/plataforma');
        } else {
            setCierre('');
            if (res.status === 403 || (res.status === 401 && accion === cerrarSesionPlataforma)) bloquear(true);
            else setError('No se confirmó el cambio. Vuelve a intentarlo o sal e ingresa de nuevo para renovar la verificación.');
        }
    }

    if (fallo || bloqueada) return <div className="mx-auto max-w-md p-8">
        <p role="alert">{fallo ? 'No se pudo verificar la sesión.' : 'Acceso interrumpido. Verifica tu sesión para continuar.'}</p>
        <a href="/plataforma" className={enlace}>{fallo ? 'Reintentar' : 'Volver al ingreso'}</a>
    </div>;

    if (!csrf) return <div ref={raiz}><Acceso /></div>;
    return (
        <div ref={raiz}>
            <header className="bg-slate-950 text-white">
                <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-4">
                    <strong className="flex items-center gap-2 text-xl"><ShieldCheck aria-hidden className="text-teal-300" />AdmiCash</strong>
                    <nav aria-label="Panel central" className="order-last grid w-full grid-cols-2 gap-1 sm:flex sm:w-auto sm:flex-wrap lg:order-none">
                        {Object.entries(navegacion).map(([clave, [label, Icono]]) => (
                            <a key={clave} href={'?vista=' + clave} aria-current={clave === vista ? 'page' : undefined}
                                className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-medium hover:bg-slate-800 aria-[current=page]:bg-teal-800">
                                <Icono size={17} aria-hidden />{label}
                            </a>
                        ))}
                    </nav>
                    <button className="flex min-h-11 items-center gap-2 px-2" disabled={!listo || ocupado} onClick={() => terminar(cerrarSesionPlataforma)}>
                        Salir <LogOut size={17} aria-hidden />
                    </button>
                </div>
            </header>
            <div className="mx-auto max-w-6xl space-y-5 px-4 py-7">
                <h1 className="text-3xl font-bold tracking-tight">{navegacion[vista][0]}</h1>
                {error && <p role="alert" className="text-red-800">{error}</p>}
                {ocupado && <p role="status">{cierre === 'comprobando' ? 'Comprobando la demo…' : 'Cerrando sesiones…'}</p>}
                {vista === 'seguridad' ? <Seguridad terminar={terminar} ocupado={!listo || ocupado} /> :
                    listo && cierre !== 'cerrando' && <div inert={ocupado} className="space-y-5">
                        <NegociosTitular csrf={csrf} bloquear={bloquear} actividad={actividad} />
                        {mostrarDemo && <DemoTitular csrf={csrf} bloquear={bloquear} actividad={actividad}
                            resultado={resultadoDemo} setResultado={setResultadoDemo} />}
                    </div>}
            </div>
        </div>
    );
}
