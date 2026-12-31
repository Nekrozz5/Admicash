import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { consultarPanelTitularAction, cambiarVigenciaTitularAction } from '@/server/actions/plataforma.actions';
import { boton, campo, ejecutar, fecha, fechaCivil, secundario, tarjeta } from '../_lib/plataforma';

const tecnico = {
    activo: 'Activo', suspendido: 'Suspendido', migrando: 'Migrando', error: 'Con error', archivado: 'Archivado'
};
const respuesta = { responde: 'Responde', sin_respuesta: 'Sin respuesta', sin_comprobar: 'Sin comprobar' };

function efecto(tipo, dia) {
    switch (tipo) {
        case 'renovar': return 'Se añadirá un mes al vencimiento o desde hoy si ya pasó o no hay fecha. El acceso no cambia.';
        case 'fijar_fecha': return 'El vencimiento quedará el ' + fechaCivil(dia) + '. La fecha no cambia el acceso.';
        case 'suspender': return 'Se impedirán nuevas aperturas de caja. Los turnos abiertos continuarán y se conservará la fecha.';
        case 'reactivar': return 'Se quitará la suspensión comercial sin cambiar la fecha. Siguen vigentes los permisos y requisitos técnicos.';
    }
}

function Negocio({ negocio, puedeGestionar, ocupado, cambiar }) {
    const { nombre, slug, vigencia, web, estadoTecnico, aviso } = negocio;
    const titulo = 'negocio-' + slug;
    const suspendida = vigencia?.suspendida;
    const vencimiento = vigencia?.venceEl;
    const color = !vigencia ? 'bg-slate-100 text-slate-700' :
        suspendida ? 'bg-amber-100 text-amber-950' : 'bg-teal-50 text-teal-900';

    function fijar(evento) {
        evento.preventDefault();
        cambiar(negocio, 'fijar_fecha', new FormData(evento.currentTarget).get('venceEl'));
    }

    return (
        <section aria-labelledby={titulo} className={tarjeta + ' min-w-0 space-y-5'}>
            <h2 id={titulo} className="text-2xl font-bold tracking-tight">{nombre}</h2>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-5 [&_dt]:mb-1 [&_dt]:text-sm [&_dt]:text-slate-600 [&_dd]:font-semibold">
                <div>
                    <dt>Acceso comercial</dt>
                    <dd className={'inline-block rounded-full px-3 py-1 ' + color}>
                        {!vigencia ? 'Sin comprobar' : suspendida ? 'Suspendido' : 'Activo'}
                    </dd>
                </div>
                <div>
                    <dt>Vencimiento</dt>
                    <dd className="py-1 tabular-nums">
                        {!vigencia ? 'Sin comprobar' : vencimiento ?
                            <time dateTime={vencimiento}>{fechaCivil(vencimiento)}</time> : 'Sin fecha'}
                        {vigencia?.vencida && <span className="ml-2 text-sm text-amber-900">Vencida</span>}
                    </dd>
                </div>
                <div><dt>Estado técnico</dt><dd>{tecnico[estadoTecnico] ?? 'Sin comprobar'}</dd></div>
                <div>
                    <dt>Sitio web</dt>
                    <dd>{respuesta[web?.estado] ?? 'Sin comprobar'}</dd>
                    {web?.instante && <dd className="mt-1 text-xs text-slate-600">
                        <time dateTime={web.instante}>{fecha(web.instante)}</time> (La Paz)
                    </dd>}
                </div>
            </dl>
            {aviso && <p role={vigencia ? 'status' : 'alert'}>{aviso}</p>}
            {!vigencia && !aviso && <p className="text-sm text-slate-600">Vigencia sin verificar. Los cambios están deshabilitados.</p>}
            {vigencia && puedeGestionar && <fieldset disabled={ocupado} className="min-w-0 space-y-4 border-t border-slate-200 pt-5">
                <legend className="sr-only">Cambiar vigencia de {nombre}</legend>
                <div className="flex flex-wrap gap-2">
                    <button className={boton} onClick={() => cambiar(negocio, 'renovar')}>Renovar un mes</button>
                    <button className={secundario + (suspendida ? '' : ' text-red-800')}
                        onClick={() => cambiar(negocio, suspendida ? 'reactivar' : 'suspender')}>
                        {suspendida ? 'Reactivar' : 'Suspender'}
                    </button>
                </div>
                <form method="post" onSubmit={fijar} className="flex flex-wrap items-end gap-2">
                    <label className="min-w-0 flex-1 basis-44 text-sm font-medium">Nuevo vencimiento
                        <input key={vigencia.revision} type="date" name="venceEl" className={campo}
                            min="0001-01-01" max="9999-12-31" defaultValue={vencimiento ?? ''} required />
                    </label>
                    <button className={secundario}>Fijar fecha</button>
                </form>
            </fieldset>}
        </section>
    );
}

export default function NegociosTitular({ csrf, bloquear, actividad }) {
    const [consulta, setConsulta] = useState(0);
    const [resultado, setResultado] = useState(null);
    const [guardando, setGuardando] = useState(false);

    useEffect(() => {
        let vigente = true;
        const envio = setTimeout(async () => {
            const res = await ejecutar(consultarPanelTitularAction, { csrf });
            if (!vigente) return;
            if (res.status === 401 || res.status === 403) return bloquear(true);
            if (res.ok) actividad.current = Date.now();
            setResultado(res);
        }, 0);
        return () => { vigente = false; clearTimeout(envio); };
    }, [csrf, bloquear, actividad, consulta]);

    async function cambiar(negocio, tipo, dia) {
        if (guardando || !window.confirm(negocio.nombre + '\n\n' + efecto(tipo, dia) + '\n\n¿Confirmar el cambio?')) return;
        const datos = {
            csrf, tenantId: negocio.tenantId, tipo,
            revisionEsperada: negocio.vigencia.revision, operacionId: crypto.randomUUID()
        };
        if (tipo === 'fijar_fecha') datos.venceEl = dia;
        setGuardando(true);
        const res = await ejecutar(cambiarVigenciaTitularAction, datos);
        setGuardando(false);
        if (res.status === 401 || res.status === 403) return bloquear(true);
        const vigencia = res.ok && res.data.tenantId === negocio.tenantId ? res.data : null;
        if (vigencia) actividad.current = Date.now();
        const aviso = vigencia ? 'Cambio guardado.' : res.status === 409 ?
            'La vigencia cambió. Actualiza antes de continuar.' :
            'No se confirmó el cambio. Actualiza antes de volver a intentarlo.';
        const data = resultado.data;
        const negocios = data.negocios.map(n => n === negocio ?
            { ...n, vigencia, estadoTecnico: vigencia?.estadoTecnico ?? n.estadoTecnico, aviso } : n);
        setResultado({ ...resultado, data: { ...data, negocios } });
    }

    const datos = resultado?.data;
    return <>
        <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-2xl text-sm text-slate-600">
                La respuesta del sitio no indica si hay cajeros conectados. El vencimiento es un aviso y no suspende el acceso.
            </p>
            <button className={secundario + ' flex items-center gap-2'} disabled={!resultado || guardando}
                onClick={() => { setResultado(null); setConsulta(consulta + 1); }}>
                <RefreshCw size={16} aria-hidden /> Actualizar negocios
            </button>
        </div>
        {!resultado && <p role="status">Consultando negocios…</p>}
        {guardando && <p role="status">Guardando cambio…</p>}
        {resultado && !resultado.ok && <p role="alert">No se pudo comprobar el directorio. Actualiza para reintentar.</p>}
        {datos && !datos.puedeGestionar && <p role="status">
            {datos.puedeLeer ? 'Solo tienes permiso para consultar la vigencia.' : 'No tienes permiso para consultar la vigencia.'}
        </p>}
        {datos && <div className="grid gap-5 md:grid-cols-2">
            {datos.negocios.map(n => <Negocio key={n.slug} negocio={n} puedeGestionar={datos.puedeGestionar}
                ocupado={guardando} cambiar={cambiar} />)}
        </div>}
    </>;
}
