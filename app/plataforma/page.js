import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { exigirEntradaPlataforma } from '@/server/tenancy/request-context';
import { leerCookie, opcionesCookie } from '@/server/lib/sesion-plataforma';
import { consultarConSesionPlataforma } from '@/server/repositories/identidad-plataforma.repo';
import { demoHabilitada } from '@/server/repositories/demo-titular.repo';
import Plataforma from './_components/Plataforma';

export const metadata = {
    title: { absolute: 'AdmiCash · Panel central' },
    description: 'Administración de negocios de AdmiCash',
    robots: { index: false, follow: false },
    manifest: null, appleWebApp: null, icons: { icon: 'data:,' }
};

export default async function Page({ searchParams }) {
    const cabeceras = await headers();
    const request = { method: cabeceras.get('x-admicash-method'), headers: cabeceras };
    let entrada;
    try {
        entrada = await exigirEntradaPlataforma(request);
    } catch {
        notFound();
    }
    const parametros = await searchParams;
    const { vista = 'negocios' } = parametros;
    if (!['negocios', 'seguridad'].includes(vista) || Object.keys(parametros).some(k => k !== 'vista')) {
        notFound();
    }
    // El documento solo entrega la prueba de una sesión comprobada. Cada
    // consulta privada vuelve a autorizarse en su propia acción.
    const nombre = opcionesCookie(entrada.origen, 'sesion').name;
    const sesion = request.method === 'GET' && leerCookie(request.headers, nombre)
        ? await consultarConSesionPlataforma(request, 'sesion') : null;
    return (
        <main className="min-h-screen bg-slate-50 text-slate-900 [overflow-wrap:anywhere]">
            <noscript>Activa JavaScript para ingresar a AdmiCash.</noscript>
            <Plataforma csrf={sesion?.data?.csrf} fallo={sesion?.status === 503} vista={vista}
                mostrarDemo={Boolean(sesion?.ok && demoHabilitada(sesion.data.actor))} />
        </main>
    );
}
