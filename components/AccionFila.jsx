'use client';

import { Tooltip } from '@base-ui/react/tooltip';
import { Pencil, Trash2, X } from 'lucide-react';

const acciones = {
    Editar: { icono: Pencil, color: 'text-teal-800 hover:bg-teal-50 focus-visible:bg-teal-50' },
    Eliminar: { icono: Trash2, color: 'text-rose-700 hover:bg-rose-50 focus-visible:bg-rose-50' },
    Quitar: { icono: X, color: 'text-slate-600 hover:bg-slate-100 focus-visible:bg-slate-100' }
};

export default function AccionFila({ accion, objeto, onClick, disabled, contenedor }) {
    const { icono: Icono, color } = acciones[accion];
    const etiqueta = `${accion} ${objeto}`;
    return (
        <Tooltip.Root disabled={disabled}>
            <Tooltip.Trigger
                render={<button type="button" disabled={disabled} />}
                aria-label={etiqueta}
                delay={320}
                onClick={onClick}
                className={`inline-flex size-11 shrink-0 items-center justify-center rounded-xl disabled:cursor-not-allowed disabled:opacity-40 motion-safe:transition-[background-color,transform] motion-safe:enabled:active:scale-95 ${color}`}
            >
                <Icono aria-hidden="true" className="size-[18px]" />
            </Tooltip.Trigger>
            <Tooltip.Portal container={contenedor}>
                <Tooltip.Positioner sideOffset={6} className="z-[80]">
                    <Tooltip.Popup className="max-w-[min(16rem,85vw)] break-words rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white shadow-md motion-safe:transition-opacity motion-safe:duration-100 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0">
                        {etiqueta}
                    </Tooltip.Popup>
                </Tooltip.Positioner>
            </Tooltip.Portal>
        </Tooltip.Root>
    );
}
