import { useCallback, useEffect, useRef, useState } from 'react';
import { demoTitularAction } from '@/server/actions/demo-titular.actions';
import { boton, ejecutar, fecha, secundario, tarjeta } from '../_lib/plataforma';

const estados = {
    apagada: 'Apagada', iniciando: 'Iniciando', disponible: 'Disponible',
    apagando: 'Apagando', incierta: 'Sin confirmar'
};
const confirmacion = {
    encender: '¿Encender la demo de AdmiCash? Generará cargos mientras esté encendida. Las cajas seguirán funcionando.',
    apagar: '¿Apagar la demo de AdmiCash? Si hay una visita en curso, se interrumpirá y se perderán sus datos temporales. Las cajas seguirán funcionando.'
};

function avisoSalida(datos) {
    if (datos?.estado === 'apagada') return '';
    if (datos?.puedeApagar) return 'La demo sigue encendida. Si sales del panel, seguirá generando cargos.';
    if (datos?.estado === 'iniciando') return 'La demo se está iniciando. Salir del panel no detiene el arranque ni los cargos.';
    if (datos?.estado === 'apagando') return 'La demo se está apagando. Aún no se confirmó la parada.';
    return 'La demo podría seguir encendida y generar cargos. Salir del panel no la apaga.';
}

async function solicitarDemo(csrf, operacion) {
    const sinRespuesta = { ok: false, status: 503 };
    let reloj;
    try {
        // El cambio puede haberse aplicado. El plazo solo limita la espera
        // de la pantalla, nunca dispara otra orden.
        const plazo = new Promise(resolve => { reloj = setTimeout(() => resolve(sinRespuesta), 25000); });
        return await Promise.race([ejecutar(demoTitularAction, { csrf, operacion }), plazo]) ?? sinRespuesta;
    } catch {
        return sinRespuesta;
    } finally {
        clearTimeout(reloj);
    }
}

export async function confirmarSalidaDemo(csrf, setResultado) {
    // Otra pestaña pudo cambiar la demo desde la última lectura de la tarjeta.
    const res = await solicitarDemo(csrf, 'comprobar');
    const aviso = avisoSalida(res.ok ? res.data : null);
    if (!aviso || window.confirm(aviso + ' ¿Quieres salir del panel de todos modos?')) return true;
    setResultado(res);
    return false;
}

export default function DemoTitular({ csrf, bloquear, actividad, resultado, setResultado }) {
    const [ocupado, setOcupado] = useState(false);
    const enCurso = useRef(false);

    const solicitar = useCallback(async operacion => {
        if (enCurso.current) return;
        if (confirmacion[operacion] && !window.confirm(confirmacion[operacion])) return;
        enCurso.current = true;
        setOcupado(true);
        const res = await solicitarDemo(csrf, operacion);
        enCurso.current = false;
        setOcupado(false);
        if (res.status === 401 || res.status === 403) return bloquear(true);
        if (res.ok) actividad.current = Date.now();
        setResultado(res);
    }, [actividad, bloquear, csrf]);

    useEffect(() => {
        const envio = setTimeout(() => solicitar('comprobar'), 0);
        return () => clearTimeout(envio);
    }, [solicitar]);

    if (resultado?.status === 404) return null;
    const datos = resultado?.ok ? resultado.data : null;
    const estado = datos?.estado ?? 'incierta';
    const comprobando = ocupado || !resultado;
    const aviso = avisoSalida(datos);
    return (
        <section className={tarjeta + ' flex flex-wrap items-center justify-between gap-5'} aria-labelledby="titulo-demo">
            <div className="space-y-1">
                <h2 id="titulo-demo" className="text-xl font-bold">Demo independiente</h2>
                <p role="status" className="font-semibold">{comprobando ? 'Comprobando…' : estados[estado]}</p>
                {!comprobando && datos?.instante && <p className="text-sm text-slate-600">
                    <time dateTime={datos.instante}>{fecha(datos.instante)}</time> (La Paz)
                </p>}
                {!comprobando && estado === 'incierta' && <p role="alert" className="max-w-lg text-sm text-amber-900">
                    {resultado.status === 409 ? 'Se rechazó la orden porque el estado cambió o hay otra operación en curso.' :
                        datos?.puedeApagar ? 'La tarea está activa, pero no se confirmó la respuesta de la web.' :
                            'No se recibió una respuesta fiable. Comprueba el estado antes de repetir una orden.'}
                </p>}
                {!comprobando && aviso && <p className="max-w-lg text-sm font-medium text-amber-900">{aviso}</p>}
                {!comprobando && (estado === 'iniciando' || estado === 'apagando' || resultado.status === 409) &&
                    <p className="text-sm text-slate-600">Vuelve a comprobar en unos segundos.</p>}
            </div>
            <div className="flex flex-wrap gap-2">
                <button disabled={comprobando} className={secundario} onClick={() => solicitar('comprobar')}>Comprobar demo</button>
                {datos?.puedeEncender && <button disabled={ocupado} className={boton} onClick={() => solicitar('encender')}>Encender demo</button>}
                {datos?.puedeApagar && <button disabled={ocupado} className={boton} onClick={() => solicitar('apagar')}>Apagar demo</button>}
            </div>
        </section>
    );
}
