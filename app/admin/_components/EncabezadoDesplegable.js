import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

export default function EncabezadoDesplegable({ abierto, children, className, ...props }) {
    return (
        <button
            type="button"
            aria-expanded={abierto}
            className={cn(
                'relative flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2 text-left text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60',
                'motion-safe:transition-colors aria-expanded:border-teal-200 aria-expanded:bg-teal-50 aria-expanded:text-teal-900',
                className
            )}
            {...props}
        >
            <span className="min-w-0 break-words">{children}</span>
            <ChevronDown aria-hidden="true" className={cn('size-6 shrink-0 text-primary motion-safe:transition-transform', abierto && 'rotate-180')} />
        </button>
    );
}
