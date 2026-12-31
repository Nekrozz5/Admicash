export default function CargaPanel({ children }) {
    return (
        <div role="status" className="operacion min-h-dvh px-4 py-6 sm:p-8">
            <div className="mx-auto max-w-6xl space-y-5">
                <div className="flex items-center gap-3 rounded-xl border bg-white p-4 text-sm font-medium">
                    <div aria-hidden="true" className="size-5 rounded-full border-2 border-slate-200 border-t-primary motion-safe:animate-spin" />
                    {children}
                </div>
                <div aria-hidden="true" className="grid grid-cols-2 gap-3 motion-safe:animate-pulse md:grid-cols-4">
                    <div className="col-span-full h-11 rounded-xl bg-slate-200" />
                    {Array.from({ length: 8 }, (_, i) => (
                        <div key={i} className="space-y-4 rounded-xl border bg-white p-4">
                            <div className="h-4 w-3/4 rounded bg-slate-200" />
                            <div className="h-3 w-1/2 rounded bg-slate-100" />
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
}
