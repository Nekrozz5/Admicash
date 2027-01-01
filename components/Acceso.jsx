import { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { ArrowLeft, CalendarDays } from 'lucide-react';
import logo from '@/biblioteca-imagenes/correccion/admicash-3-logotipo-528.webp';

function FechaLocal() {
    const [fecha, setFecha] = useState('');
    useEffect(() => {
        const formato = new Intl.DateTimeFormat('es-BO', {
            timeZone: 'America/La_Paz', day: 'numeric', month: 'long', year: 'numeric'
        });
        const actualizar = () => setFecha(formato.format(new Date()));
        actualizar();
        const reloj = setInterval(actualizar, 60000);
        return () => clearInterval(reloj);
    }, []);
    return <span className="hidden items-center gap-2 text-sm text-slate-600 sm:inline-flex">
        <CalendarDays className="size-4" aria-hidden="true" />{fecha}
    </span>;
}

export default function Acceso({ children, inicio = false, negocio, style }) {
    return (
        <main className="acceso flex min-h-dvh flex-col" style={style}>
            <header className="flex min-h-16 sm:min-h-[76px] items-center justify-between gap-5 border-b border-slate-200/80 bg-white px-5 sm:px-[5%]">
                <Image src={logo} alt="Admicash" width={176} unoptimized className="-ml-3 h-auto w-36 sm:w-44" loading="eager" />
                {inicio ? <FechaLocal /> : (
                    <Link href="/" className="inline-flex min-h-11 items-center gap-2 rounded-lg text-sm font-medium text-slate-600 hover:text-primary">
                        <ArrowLeft className="size-4" /> Inicio
                    </Link>
                )}
            </header>
            <div className="flex flex-1 flex-col items-center justify-center px-4 py-5">
                {negocio && <p className="mb-5 max-w-md break-words text-center text-sm font-medium text-slate-600">{negocio}</p>}
                {children}
            </div>
        </main>
    );
}
