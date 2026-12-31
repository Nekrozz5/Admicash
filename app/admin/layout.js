'use client';

import { Suspense, useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import simbolo from '@/biblioteca-imagenes/correccion/admicash-7-simbolo-120.webp';
import { usePathname, useSearchParams } from 'next/navigation';
import { AdminProvider, useAdmin } from './_context/AdminContext';
import { PasswordInput } from '@/components/ui/password-input';
import Avisos from './_components/Avisos';
import Asistente from './_components/Asistente';
import { consultarVigenciaLocalAction } from '@/server/actions/suscripciones.actions';
import { aviso, cambios, dia, esVigenciaDePrueba, estados, siguiente } from '../plataforma/_lib/suscripciones';
import { DetallePrueba } from '../plataforma/_lib/prueba';
import { 
    ArrowRight,
    Landmark, 
    BarChart3, 
    Package, 
    Layers, 
    Users, 
    Download, 
    Settings, 
    X, 
    LogOut,
    Crosshair, 
    ShoppingCart, 
    AlertCircle, 
    CheckCircle2, 
    Folder,
    TrendingUp,
    LifeBuoy
} from 'lucide-react';
import { LogoMarca } from './_components/Marca';
import { estiloMarca } from './_lib/marca';
import CargaPanel from '@/components/CargaPanel';
import Acceso from '@/components/Acceso';
import packageInfo from '../../package.json';

function VigenciaLocal({ rol }) {
    const [intento, actualizar] = useState(0);
    const [resultado, mostrar] = useState(null);
    useEffect(() => {
        let activo = true;
        const envio = setTimeout(async () => {
            try {
                const res = await consultarVigenciaLocalAction();
                if (activo) mostrar(res);
            } catch {
                if (activo) mostrar({ ok: false });
            }
        }, 0);
        return () => { activo = false; clearTimeout(envio); };
    }, [intento]);
    const datos = resultado?.data;
    if ((resultado?.ok && !datos) || [401, 403].includes(resultado?.status)) return null;
    const enPeriodoDePrueba = datos && esVigenciaDePrueba(datos);
    const estilo = datos?.apertura === false || datos?.estado === 'gracia' ?
        'border-amber-300 bg-amber-50 text-amber-950' : 'border-slate-200 bg-white text-slate-800';
    return <section aria-label="Vigencia de mi negocio" className={'mb-4 rounded-xl border p-4 text-sm ' + estilo}>
        {!resultado ? <p role="status">Consultando vigencia…</p> : <>
            {datos ? <div className="space-y-1">
                <h2 className="font-bold">Mi suscripción · {estados[datos.estado]}</h2>
                <p>{aviso(datos)} {!enPeriodoDePrueba && siguiente(datos) + '.'}</p>
                {enPeriodoDePrueba && datos.prueba && <DetallePrueba prueba={datos.prueba} resumido />}
                {enPeriodoDePrueba && datos.estado === 'vencida' && <p>{rol === 'propietario'
                    ? 'Para continuar, solicita el alta de un plan a AdmiCash.'
                    : 'El propietario del negocio puede solicitar el alta de un plan a AdmiCash.'}</p>}
                {datos.programado && datos.programado.efectivaDesde !== datos.proximaFecha &&
                    <p>{cambios[datos.programado.tipo]} programada para el {dia(datos.programado.efectivaDesde)}.</p>}
                <p>Nuevos turnos · {datos.apertura ? 'Permitidos según tu rol' : 'Bloqueados'}</p>
                <p>Comparación · {!datos.consultar ? 'Sin acceso' : datos.filtrar ? 'Con filtros' : 'Solo totales generales'}</p>
                {!datos.apertura && <p>Con conexión, puedes cobrar y conciliar los turnos abiertos con los permisos habituales.</p>}
                <p className="text-xs">Consulta del {dia(datos.hoy)} · Cortes a las 00:00 de La Paz</p>
            </div> : <p role="alert">No se pudo consultar la vigencia.</p>}
            <button type="button" className="min-h-11 font-semibold underline" onClick={() => { mostrar(null); actualizar(i => i + 1); }}>
                {datos ? 'Actualizar vigencia' : 'Reintentar consulta de vigencia'}
            </button>
        </>}
    </section>;
}

const accesos = [
    ['resumen', 'movimientos-resumen', 'Movimientos del turno'],
    ['resumen', 'metas-servicios', 'Metas y servicios'],
    ['catalogo', 'lista-articulos', 'Productos y categorías'],
    ['insumos', 'stock-insumos', 'Existencias y alertas'],
    ['insumos', 'compra-insumos', 'Registrar compra'],
    ['insumos', 'nuevo-insumo', 'Nuevo insumo'],
    ['insumos', 'mermas-insumos', 'Registrar merma'],
    ['insumos', 'conteo-insumos', 'Conteo físico'],
    ['insumos', 'kardex-insumos', 'Kardex']
];

function normalizarBusqueda(texto) {
    return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function AdminShell({ children }) {
    const pathname = usePathname();
    const searchParams = useSearchParams();
    const {
        datos,
        cargando,
        adminAutenticado,
        setAdminAutenticado,
        turnoAuditadoId,
        cargarTodo,
        mensaje,
        error,
        setError,
        setMensaje,
        limpiarAlertas,
        handleLogout
    } = useAdmin();

    // Estado del formulario de Login Administrativo
    const [loginAdminPin, setLoginAdminPin] = useState('');
    const [loginAdminNombreManual, setLoginAdminNombreManual] = useState('');
    const [cerrandoSesion, setCerrandoSesion] = useState(false);

    const [consulta, setConsulta] = useState('');
    const [sidebarAbierto, setSidebarAbierto] = useState(false);
    const navegacion = useRef(null);
    const botonMenuPrincipalRef = useRef(null);
    const botonCerrarMenuRef = useRef(null);

    function cerrarSidebar(destino) {
        setConsulta('');
        setSidebarAbierto(false);
        requestAnimationFrame(() => {
            if (destino instanceof HTMLElement) {
                if (destino.id === 'kardex-insumos' && destino.getAttribute('aria-expanded') === 'false') destino.click();
                destino.focus({ preventScroll: true });
                destino.scrollIntoView({ block: 'start' });
            } else botonMenuPrincipalRef.current?.focus();
        });
    }

    useEffect(() => {
        if (!sidebarAbierto) return;
        botonCerrarMenuRef.current?.focus();
        const cerrarConEscape = evento => {
            if (evento.key === 'Escape' && !evento.defaultPrevented) cerrarSidebar();
        };
        window.addEventListener('keydown', cerrarConEscape);
        return () => window.removeEventListener('keydown', cerrarConEscape);
    }, [sidebarAbierto]);

    async function handleLoginAdmin(e) {
        e.preventDefault();
        limpiarAlertas();
        try {
            const payload = {
                accion: 'login',
                nombreUsuario: loginAdminNombreManual.trim(),
                pin: loginAdminPin
            };

            const res = await fetch('/api/auth', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error);
            if (!['admin', 'propietario', 'developer'].includes(data.usuario.rol)) {
                await fetch('/api/auth', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ accion: 'logout' })
                }).catch((logoutErr) => {
                    console.error('Error al revocar sesión no autorizada:', logoutErr);
                });
                throw new Error('Acceso denegado: este panel es exclusivo para Administradores y Propietarios(as).');
            }
            if (pathname !== '/admin/sucursales') setAdminAutenticado(data.usuario);
            setLoginAdminPin('');
            setLoginAdminNombreManual('');
            await cargarTodo();
        } catch (err) {
            setLoginAdminPin('');
            setError(err.message);
        }
    }

    async function cerrarSesion() {
        setSidebarAbierto(false);
        setCerrandoSesion(true);
        try {
            await handleLogout();
        } finally {
            setCerrandoSesion(false);
        }
    }

    if (cargando) return <CargaPanel>Cargando Panel de Administración...</CargaPanel>;

    // 1. PANTALLA DE LOGIN SI NO HAY SESIÓN ADMINISTRATIVA
    if (!adminAutenticado) {
        return (
            <Acceso negocio={datos.configuracionNegocio?.nombre_negocio}>
                <div className="panel-acceso w-full max-w-md p-6 sm:p-8">
                    <div className="mb-6">
                        <h1 className="text-2xl font-semibold tracking-tight">Acceso Administrativo</h1>
                        <p className="mt-2 text-sm text-slate-600">Ingresa para gestionar tu negocio.</p>
                    </div>

                    {error && (
                        <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">
                            {error}
                        </div>
                    )}

                    <form onSubmit={handleLoginAdmin} className="space-y-4">
                        <div>
                            <label htmlFor="usuario-admin" className="mb-1.5 block text-sm font-semibold text-slate-700">
                                Usuario
                            </label>
                            <input
                                type="text"
                                id="usuario-admin"
                                placeholder="Nombre de usuario"
                                autoComplete="username"
                                required
                                value={loginAdminNombreManual}
                                onChange={(e) => setLoginAdminNombreManual(e.target.value)}
                                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-slate-800 focus:outline-none focus:ring-1 focus:ring-slate-800"
                            />
                        </div>
                        <div>
                            <label htmlFor="clave-admin" className="mb-1.5 block text-sm font-semibold text-slate-700">
                                PIN / Contraseña
                            </label>
                            <PasswordInput id="clave-admin" autoComplete="current-password"
                                placeholder="Ingresa tu PIN o contraseña"
                                required
                                value={loginAdminPin}
                                onChange={(e) => setLoginAdminPin(e.target.value)}
                                className="h-10 border-slate-300 px-3.5 text-sm text-slate-900 placeholder-slate-400 focus-visible:ring-slate-800 focus-visible:border-slate-800"
                            />
                        </div>
                        <button
                            type="submit"
                            className="inline-flex w-full items-center justify-center gap-2"
                        >
                            Entrar al Panel Admin <ArrowRight className="size-4" />
                        </button>
                    </form>
                    <div className="mt-5 border-t border-slate-100 pt-3 text-center">
                        <Link href="/caja" className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-primary hover:underline">
                            Ir a Caja <ArrowRight className="size-4" />
                        </Link>
                    </div>
                </div>
            </Acceso>
        );
    }

    if (pathname === '/admin/sucursales') {
        return <main className="min-h-screen bg-slate-50 p-3 text-slate-900 sm:p-6">
            <div className="mx-auto max-w-4xl">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <h1 className="text-xl font-bold">Sucursales</h1>
                    <button className="min-h-11 underline" onClick={cerrarSesion}>Cerrar sesión</button>
                </div>
                {mensaje && <p role="status">{mensaje}</p>}
                {children}
            </div>
        </main>;
    }

    if (pathname === '/admin/configuracion' && searchParams.get('incorporacion') === '1') {
        return <main className="mx-auto max-w-2xl space-y-4 px-5 py-10 text-slate-900">
            <h1 className="text-2xl font-bold">Recuperar configuración inicial</h1>
            {adminAutenticado.rol === 'propietario' ? <Asistente recuperacion key={adminAutenticado.id} /> : <>
                <p role="alert">Se requiere la cuenta del primer propietario.</p>
                <Link href="/admin/configuracion" className="underline">Volver a configuración</Link>
            </>}
        </main>;
    }

    const configActual = datos.configuracionNegocio || {
        usa_vencimiento: 0,
        usa_recetas_ensamblaje: 0,
        configurado: 0
    };
    const esDeveloper = adminAutenticado?.rol === 'developer';
    const esPrivilegiado = ['propietario', 'developer'].includes(adminAutenticado?.rol);
    const rolesConPrivilegios = ['admin', 'propietario', 'developer'].includes(adminAutenticado?.rol);
    const usaRecetas = Boolean(configActual.usa_recetas_ensamblaje);

    const pestanas = [
        { id: 'arqueos', corto: 'Arqueos', titulo: 'Arqueos y cierres', Icon: Landmark },
        { id: 'resumen', corto: 'Ventas', titulo: 'Ventas y resumen', Icon: BarChart3 },
        { id: 'catalogo', corto: 'Catálogo', titulo: usaRecetas ? 'Artículos y ensamblaje' : 'Catálogo y stock', Icon: Package },
        usaRecetas && { id: 'insumos', corto: 'Insumos', titulo: 'Materiales e insumos', Icon: Layers },
        { id: 'usuarios', corto: 'Usuarios', titulo: 'Usuarios y roles', Icon: Users },
        adminAutenticado.sedeId && { id: 'sucursales', corto: 'Sucursales', titulo: 'Sucursales', Icon: Landmark },
        { id: 'exportacion', corto: 'Reportes', titulo: 'Exportar reportes', Icon: Download },
        rolesConPrivilegios && { id: 'inteligencia', corto: 'Análisis', titulo: 'Inteligencia y alertas', Icon: TrendingUp },
        adminAutenticado.rol === 'propietario' && { id: 'soporte', corto: 'Soporte', titulo: 'Centro de soporte técnico', Icon: LifeBuoy },
        esPrivilegiado && { id: 'configuracion', corto: 'Ajustes', titulo: 'Configuración', Icon: Settings }
    ].filter(Boolean).map(p => ({ ...p, href: '/admin/' + p.id }));

    const buscar = sidebarAbierto && normalizarBusqueda(consulta);
    const resultados = buscar ? [
        ...pestanas,
        ...accesos.flatMap(([modulo, id, titulo]) => {
            const destino = pestanas.find(p => p.id === modulo);
            return destino ? [{ ...destino, id, titulo, href: destino.href + '#' + id }] : [];
        })
    ].filter(p => normalizarBusqueda([p.titulo, p.corto, p.id].join(' ')).includes(buscar)) : pestanas;

    const pestanaActiva = pestanas.find((p) => pathname === p.href || pathname.startsWith(p.href + '/')) || pestanas[0];

    return (
        <div
            className="operacion relative flex h-dvh xl:pl-[96px]"
            style={estiloMarca(configActual)}
        >
            {/* BACKDROP SEMITRANSPARENTE */}
            {sidebarAbierto && (
                <div
                    onClick={cerrarSidebar}
                    className="fixed inset-0 bg-slate-950/50 backdrop-blur-xs z-40 transition-opacity duration-300"
                    aria-hidden="true"
                />
            )}

            <aside aria-label="Menú principal de administración"
                className={`fixed inset-y-0 left-0 z-50 flex-col overflow-y-auto border-r border-slate-200 bg-white p-2 ${
                    sidebarAbierto ? 'menu-abierto flex w-80 max-w-[92vw] shadow-xl' : 'hidden w-24 xl:flex'
                }`}>
                {sidebarAbierto ? (
                    <div className="mb-3 flex items-center gap-2 border-b p-3">
                        <LogoMarca valor={configActual.logo_url} />
                        <div className="min-w-0 flex-1">
                            <h2 className="truncate text-sm font-semibold">{configActual.nombre_negocio || 'Administración'}</h2>
                            <p className="text-xs text-slate-600">
                                {datos.cajasAbiertas?.length === 1
                                    ? `Turno #${datos.cajasAbiertas[0].id} activo`
                                    : `${datos.cajasAbiertas?.length || 0} turnos activos`}
                            </p>
                        </div>
                        <button ref={botonCerrarMenuRef} type="button" onClick={cerrarSidebar}
                            className="grid size-11 place-items-center rounded-xl hover:bg-slate-100" title="Cerrar menú (Esc)">
                            <X className="size-5" />
                        </button>
                    </div>
                ) : (
                    <Link href="/" className="mx-auto mb-2 rounded-xl" title="Inicio">
                        <Image src={simbolo} width={56} alt="Admicash" unoptimized />
                    </Link>
                )}
                {sidebarAbierto && (
                    <input type="search" value={consulta} aria-label="Buscar función" placeholder="Buscar función…"
                        className="mb-3 min-h-11 w-full rounded-xl border bg-slate-50 px-3 text-base"
                        onChange={evento => setConsulta(evento.target.value)}
                        onKeyDown={evento => {
                            if (evento.key === 'Enter' && !evento.nativeEvent.isComposing)
                                navegacion.current?.querySelector('a')?.click();
                        }} />
                )}
                <nav ref={navegacion} className="space-y-1" aria-label="Módulos administrativos">
                    {!resultados.length && <p role="status" className="p-3 text-sm text-slate-600">Sin coincidencias</p>}
                    {resultados.map(({ id, href, titulo, corto, Icon }) => (
                        <Link key={id} href={href} title={titulo}
                            aria-current={pestanaActiva.id === id ? 'page' : undefined}
                            onClick={evento => {
                                limpiarAlertas();
                                if (href.startsWith(pathname + '#')) {
                                    evento.preventDefault();
                                    cerrarSidebar(document.getElementById(id));
                                } else if (sidebarAbierto) cerrarSidebar();
                            }}
                            className={`flex items-center rounded-xl font-medium transition-colors ${
                                sidebarAbierto ? 'min-h-11 gap-3 px-3 text-sm' : 'min-h-[58px] flex-col justify-center gap-1 text-xs'
                            } ${
                                pestanaActiva.id === id ? 'bg-[#dff3f1] text-teal-900' : 'text-slate-600 hover:bg-slate-100'
                            }`}>
                            <Icon className="size-5 shrink-0" />
                            {sidebarAbierto ? titulo : corto}
                        </Link>
                    ))}
                </nav>
                {sidebarAbierto && (
                    <div className="mt-auto space-y-3 px-3 pb-3 pt-6">
                        <div className="border-t pt-4">
                            <p className="truncate text-sm font-semibold">{adminAutenticado.nombre}</p>
                            <p className="text-xs text-slate-600">
                                {adminAutenticado.rol === 'propietario' ? 'Propietario(a)' : esDeveloper ? 'Desarrollador' : 'Administrador'}
                            </p>
                        </div>
                        <button onClick={cerrarSesion} disabled={cerrandoSesion}
                            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border text-sm font-medium hover:bg-slate-50">
                            <LogOut className="size-4" /> Cerrar Sesión
                        </button>
                        <div className="flex items-center justify-between text-xs text-slate-600">
                            <Link href="/" className="inline-flex min-h-11 items-center font-semibold text-primary">Menú principal</Link>
                            <span>Admicash v{packageInfo.version}</span>
                        </div>
                    </div>
                )}
            </aside>

            {/* ÁREA PRINCIPAL DERECHA */}
            <main inert={sidebarAbierto} className="flex-1 flex flex-col min-w-0 w-full overflow-y-auto">
                {/* BARRA SUPERIOR LIMPIA CON BOTÓN DE MENÚ (3 LÍNEAS) */}
                <header className="marca-acento bg-white border-b border-slate-200 px-2 sm:px-6 py-2.5 sticky top-0 z-30 shadow-xs">
                    <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                            <button
                                ref={botonMenuPrincipalRef}
                                type="button"
                                onClick={() => setSidebarAbierto(true)}
                                aria-label="Abrir menú de navegación"
                                aria-expanded={sidebarAbierto}
                                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-2 px-3 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 transition-colors border border-slate-300 shadow-xs cursor-pointer group shrink-0"
                                title="Abrir menú de navegación"
                            >
                                <span className="flex flex-col gap-1 w-4 h-3.5 justify-center items-center">
                                    <span className="w-4 h-0.5 bg-slate-700 rounded-full group-hover:bg-slate-900 transition-colors" />
                                    <span className="w-4 h-0.5 bg-slate-700 rounded-full group-hover:bg-slate-900 transition-colors" />
                                    <span className="w-4 h-0.5 bg-slate-700 rounded-full group-hover:bg-slate-900 transition-colors" />
                                </span>
                                <span className="text-xs font-semibold text-slate-800 hidden sm:inline">Menú</span>
                            </button>

                            {/* Título del módulo activo */}
                            <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                    <span className="shrink-0">
                                        {pestanaActiva?.Icon ? (
                                            <pestanaActiva.Icon className="w-5 h-5 text-slate-700" />
                                        ) : (
                                            <Folder className="w-5 h-5 text-slate-700" />
                                        )}
                                    </span>
                                    <h1 className="text-base sm:text-lg font-bold text-slate-900 tracking-tight leading-tight truncate">
                                        <span className="sm:hidden">{pestanaActiva.corto}</span>
                                        <span className="hidden sm:inline">{pestanaActiva.titulo}</span>
                                    </h1>
                                </div>
                                <p className="text-[11px] sm:text-xs text-slate-500 mt-0.5 truncate">
                                    {adminAutenticado.sedeId ? `Sede #${adminAutenticado.sedeId}` : 'Sede única'} · {configActual.nombre_negocio || 'Panel Admin'} &bull; {configActual.modalidad_nombre}
                                </p>
                            </div>
                        </div>

                        {/* Accesos e Indicadores Rápidos */}
                        <div className="flex items-center gap-2 shrink-0">
                            {!cerrandoSesion && (
                                <Avisos key={`${adminAutenticado.tenantId}:${adminAutenticado.id}:${adminAutenticado.rol}`} />
                            )}
                            {turnoAuditadoId && (
                                <div className="inline-flex items-center gap-1.5 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 text-xs text-sky-800 font-medium">
                                    <Crosshair className="w-3.5 h-3.5 text-sky-700" />
                                    <span className="font-semibold hidden sm:inline">Turno #{turnoAuditadoId}</span>
                                    <span className="font-semibold sm:hidden">#{turnoAuditadoId}</span>
                                </div>
                            )}
                            <a
                                href="/caja"
                                className="marca-secundaria marca-enlace inline-flex min-h-11 items-center gap-1.5 px-3 py-1.5 rounded-xl text-sm font-semibold"
                            >
                                <ShoppingCart className="w-3.5 h-3.5" />
                                <span className="hidden sm:inline">Ir a Caja POS</span>
                                <span className="sm:hidden">Caja</span>
                            </a>
                        </div>
                    </div>
                </header>

                {/* CONTENIDO DEL MÓDULO */}
                <div className="contenido-admin mx-auto w-full min-w-0 max-w-[1440px] flex-1 p-3 sm:p-5 xl:p-6">
                    {error && (
                        <div className="mb-4 rounded-xl border border-red-200 bg-red-50 p-4 text-xs sm:text-sm text-red-800 flex items-start gap-2 shadow-xs">
                            <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                            <div>
                                <strong className="font-semibold">Error:</strong> {error}
                            </div>
                        </div>
                    )}
                    {mensaje && (
                        <div role="status" className="aviso-exito flex items-center gap-2">
                            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                            <div className="flex-1">{mensaje}</div>
                            <button type="button" aria-label="Cerrar aviso" className="grid size-11 shrink-0 place-items-center" onClick={() => setMensaje(null)}><X className="size-4" /></button>
                        </div>
                    )}

                    {process.env.NODE_ENV !== 'production' && pathname === '/admin/resumen' &&
                        ['propietario', 'admin'].includes(adminAutenticado.rol) &&
                        <VigenciaLocal key={`${adminAutenticado.tenantId}:${adminAutenticado.id}:${adminAutenticado.rol}`} rol={adminAutenticado.rol} />}
                    {children}
                </div>
            </main>

        </div>
    );
}

export default function AdminLayout({ children }) {
    const soloSedes = usePathname() === '/admin/sucursales';
    return (
        <Suspense fallback={<p role="status">Cargando Panel de Administración...</p>}>
            <AdminProvider key={soloSedes ? 'sedes' : 'general'} soloSedes={soloSedes}>
                <AdminShell>{children}</AdminShell>
            </AdminProvider>
        </Suspense>
    );
}
