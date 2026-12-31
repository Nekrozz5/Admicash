'use client';

import { Children, cloneElement, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { TableRow } from '@/components/ui/table';

// Las posiciones siguen el encabezado de cada tabla. Solo las columnas con
// etiqueta se pliegan. El resto conserva sus acciones y su estado en móvil.
const columnas = {
    productos: ['ID', 'titulo', 'nota', 'Modalidad', 'valor', 'Costo unitario', 'Ganancia unitaria', 'Vencimiento', 'estado', 'acciones'],
    insumos: ['titulo', 'valor', 'Consumo diario', 'Punto de reorden', 'Compra sugerida', 'Costo estimado', 'nota', 'estado', 'acciones'],
    almacen: ['titulo', 'valor', 'Costo unitario', 'Vencimiento'],
    kardex: ['ID', 'estado', 'titulo', 'nota', 'valor', 'Presentación', 'Stock resultante', 'Costo promedio', 'Costo total', 'Motivo / Proveedor'],
    ventas: ['titulo', 'valor', 'nota', 'Fecha y hora', 'Operador', 'Cambio', 'estado', 'Descripción', 'acciones'],
    turnos: ['titulo', 'nota', 'Abierta por', 'valor', 'Fondo inicial', 'Efectivo esperado', 'Efectivo real', 'estado', 'Total QR', 'acciones'],
    movimientos: ['titulo', 'Fecha y hora', 'Operador', 'nota', 'Documento fiscal', 'valor', 'estado', 'acciones']
};
const visibles = new Set(['titulo', 'valor', 'nota', 'estado', 'acciones']);

export default function FilaAdaptable({ tipo, nombre, children, ...props }) {
    const [abierta, cambiar] = useState(false);
    return (
        <TableRow {...props} data-abierta={abierta}>
            {Children.toArray(children).map((celda, indice) => {
                const columna = columnas[tipo][indice];
                const detalle = !visibles.has(columna);
                return cloneElement(celda, { 'data-campo': detalle ? 'detalle' : columna },
                    detalle && <span aria-hidden="true" className="etiqueta-movil">{columna}</span>,
                    celda.props.children,
                    columna === 'titulo' && (
                        <button type="button" className="abrir-fila" aria-expanded={abierta}
                            aria-label={`${abierta ? 'Ocultar' : 'Ver'} detalles de ${nombre}`}
                            onClick={() => cambiar(valor => !valor)}>
                            <ChevronDown aria-hidden="true" className="size-5 motion-safe:transition-transform" />
                        </button>
                    )
                );
            })}
        </TableRow>
    );
}
