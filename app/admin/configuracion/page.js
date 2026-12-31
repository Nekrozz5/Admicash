'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAdminContext } from '../_context/AdminContext';
import TabConfigFiscal from '../_components/TabConfigFiscal';
import TabConfiguracionCorreos from '../_components/TabConfiguracionCorreos';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Settings, Mail } from 'lucide-react';

export default function ConfiguracionPage() {
    const router = useRouter();
    const {
        datos,
        cargarTodo,
        setMensaje,
        setError,
        limpiarAlertas,
        adminAutenticado
    } = useAdminContext();

    const [pestanaActiva, setPestanaActiva] = useState('modalidad');

    return (
        <div className="mx-auto w-full max-w-6xl">
            {/* PESTAÑAS PRINCIPALES DE CONFIGURACIÓN */}
            <Tabs
                value={pestanaActiva}
                onValueChange={setPestanaActiva}
                className="w-full"
            >
                <TabsList className="mx-auto grid h-auto w-full max-w-2xl grid-cols-2 gap-1 rounded-xl border bg-slate-100 p-1 sm:mb-2">
                    <TabsTrigger
                        value="modalidad"
                        aria-label="Modalidad y Régimen Fiscal"
                        className="min-h-11 min-w-0 gap-2 whitespace-normal rounded-lg px-1 py-2 text-sm font-medium text-slate-600 aria-selected:bg-white aria-selected:text-primary aria-selected:shadow-sm"
                    >
                        <Settings className="hidden size-4 shrink-0 sm:block" />
                        <span>Modalidad<span className="hidden sm:inline"> y Régimen Fiscal</span></span>
                    </TabsTrigger>

                    <TabsTrigger
                        value="correos"
                        aria-label="Servidor SMTP y Notificaciones"
                        className="min-h-11 min-w-0 gap-2 whitespace-normal rounded-lg px-1 py-2 text-sm font-medium text-slate-600 aria-selected:bg-white aria-selected:text-primary aria-selected:shadow-sm"
                    >
                        <Mail className="hidden size-4 shrink-0 sm:block" />
                        <span className="sm:hidden">Correos</span>
                        <span className="hidden sm:inline">Servidor SMTP y Notificaciones</span>
                    </TabsTrigger>
                </TabsList>

                {/* CONTENIDO 1: MODALIDAD DE NEGOCIO Y RÉGIMEN FISCAL */}
                <TabsContent value="modalidad" className="outline-none focus:outline-none">
                    <TabConfigFiscal
                        datos={datos}
                        adminAutenticado={adminAutenticado}
                        onConfiguracionGuardada={() => router.push('/admin/catalogo')}
                        cargarTodo={cargarTodo}
                        setMensaje={setMensaje}
                        setError={setError}
                        limpiarAlertas={limpiarAlertas}
                    />
                </TabsContent>

                {/* CONTENIDO 2: CONFIGURACIÓN SMTP Y DESTINATARIOS CON VERIFICACIÓN */}
                <TabsContent value="correos" className="outline-none focus:outline-none">
                    <TabConfiguracionCorreos
                        adminAutenticado={adminAutenticado}
                        setMensajeGlobal={setMensaje}
                        setErrorGlobal={setError}
                    />
                </TabsContent>
            </Tabs>
        </div>
    );
}
