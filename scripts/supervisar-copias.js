'use strict';

// El verificador externo debe restaurar y cotejar el contenido antes de entregarlo aquí.
// Ninguna decisión de este módulo abre tráfico ni autoriza escrituras en una base.
const { setTimeout: esperar } = require('node:timers/promises');
const { objetivos, ventanaMs: ventana } = require('./lib/objetivos-recuperacion');
const intervalo = 90_000;

function crearSupervisor({ negocios, verificar, publicar, preventivo = false, rpoMinutos,
    reloj = () => [Date.now(), performance.now()] }) {
    const { limiteMs: limite, avisoMs, paradaMs } = objetivos(rpoMinutos);
    if (!Array.isArray(negocios) || negocios.length !== 2 || new Set(negocios).size !== 2 ||
        negocios.some(n => typeof n !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(n)) ||
        typeof verificar !== 'function' || (publicar !== undefined && typeof publicar !== 'function') ||
        typeof preventivo !== 'boolean') {
        throw new Error('Se requieren dos negocios distintos y su verificador.');
    }
    const bases = ['control_plane', ...negocios];
    const [inicio, origen] = reloj();
    let anterior = inicio, previo = origen, proxima = 0, ocupado = false;
    let revision = 0, ultimo = null, fin = null, maximoMs = 0, cortes = 0;
    let pausa = null, pausas = 0, pausaMaximaMs = 0;
    const vistos = new Set();

    function cerrar(causa = 'cerrada') {
        fin ??= causa;
    }

    function invalidar() {
        if (estado().vigente) {
            pausa = previo;
            pausas++;
        }
        revision++;
        // La copia pierde validez, pero su antigüedad sigue contando hasta el reemplazo.
        proxima = 0;
    }

    function estado() {
        const [ahora, mono] = reloj();
        if (![inicio, origen, ahora, mono].every(Number.isFinite) || ahora < anterior || mono < previo ||
            Math.abs(ahora - inicio - (mono - origen)) > 1000) cerrar('reloj');
        anterior = ahora;
        previo = mono;
        const transcurrido = Math.max(ahora - inicio, mono - origen);
        const edadMs = ultimo ? Math.ceil(Math.max(ahora - ultimo.corte, inicio + transcurrido - ultimo.corte)) : null;
        if (edadMs !== null && !fin) {
            maximoMs = Math.max(maximoMs, edadMs);
            if (edadMs > limite) cerrar('antiguedad');
        }
        if (pausa !== null && !fin) pausaMaximaMs = Math.max(pausaMaximaMs, Math.ceil(mono - pausa));
        if (transcurrido >= ventana) cerrar('vencida');
        if (preventivo && (edadMs ?? transcurrido) >= paradaMs) cerrar('parada_preventiva');
        const causa = fin || (!ultimo ? 'sin_corte' : ultimo.revision !== revision ? 'revocacion' : null);
        const aviso = preventivo && !fin && edadMs !== null && edadMs >= avisoMs;
        return { vigente: causa === null, causa, aviso, limiteMs: limite, pausas, pausaMaximaMs,
            edadMs, maximoMs, cortes, restanteMs: Math.max(0, Math.floor(ventana - transcurrido)),
            esperaMs: Math.max(0, Math.ceil(proxima - transcurrido)) };
    }

    function validar(lote, desde) {
        if (!Array.isArray(lote) || lote.length !== bases.length) return false;
        const versiones = new Set();
        for (const base of bases) {
            const dato = lote.find(x => x?.base === base);
            if (!dato || dato.verificado !== true || dato.esquema !== (base === 'control_plane' ? 'control' : 'v30') ||
                typeof dato.version !== 'string' || !/^[a-zA-Z0-9_./+=~-]{1,1024}$/.test(dato.version) || dato.version === 'null' ||
                !Number.isSafeInteger(dato.corte) || dato.corte < desde || dato.corte > anterior ||
                typeof dato.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(dato.sha256) ||
                vistos.has(dato.version) || versiones.has(dato.version)) return false;
            versiones.add(dato.version);
        }
        const corte = Math.min(...lote.map(x => x.corte));
        if (anterior - corte > limite || (ultimo && corte <= ultimo.corte)) return false;
        return { corte, versiones };
    }

    async function ronda(signal) {
        if (signal?.aborted) cerrar('cancelada');
        const s = estado();
        if (fin || ocupado || s.esperaMs > 0) return { ...s, aceptada: false };
        const desde = anterior, generacion = revision;
        const cancelar = () => cerrar('cancelada');
        signal?.addEventListener('abort', cancelar, { once: true });
        ocupado = true;
        proxima = (Math.floor(Math.max(previo - origen, anterior - inicio) / intervalo) + 1) * intervalo;
        try {
            const lote = await verificar({ invalidar, desde, restanteMs: s.restanteMs, signal });
            // Hasta terminar la entrega sigue contando la edad del corte anterior.
            function vigente() {
                estado();
                return !fin && generacion === revision;
            }
            const candidato = vigente() && validar(lote, desde);
            if (!candidato) {
                if (lote !== null && generacion === revision) cerrar('lote_invalido');
                return { ...estado(), aceptada: false };
            }
            if (publicar) await publicar({ numero: cortes + 1, vigente });
            if (!vigente()) return { ...estado(), aceptada: false };
            for (const v of candidato.versiones) vistos.add(v);
            ultimo = { corte: candidato.corte, revision };
            pausa = null;
            cortes++;
            return { ...estado(), aceptada: true };
        } catch (error) {
            cerrar('fallo');
            throw error;
        } finally {
            ocupado = false;
            signal?.removeEventListener('abort', cancelar);
        }
    }

    // Una omisión explícita (null) conserva solo la vigencia restante del corte anterior.
    async function siguiente(signal) {
        for (;;) {
            const s = estado();
            if (signal?.aborted) cerrar('cancelada');
            if (fin || ocupado) return { ...estado(), aceptada: false };
            if (!s.esperaMs) return ronda(signal);
            try {
                await esperar(Math.min(s.esperaMs, s.restanteMs, 1000), undefined, { signal });
            } catch (error) {
                cerrar('cancelada');
                throw error;
            }
        }
    }
    return { estado, ronda, siguiente, invalidar, cerrar: () => cerrar() };
}

module.exports = { crearSupervisor };
