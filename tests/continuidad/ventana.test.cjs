'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { crearSupervisor } = require('../../scripts/supervisar-copias');

const negocios = ['cafe', 'aromas'];
function lote(t) {
    return ['control_plane', ...negocios].map((base, i) => ({
        base, corte: t, sha256: 'a'.repeat(64), version: base + '-' + t,
        esquema: i === 0 ? 'control' : 'v30', verificado: true
    }));
}

test('solo null permite omitir una ronda, una respuesta ausente corta la vigilancia', async () => {
    let t = 0;
    const s = crearSupervisor({ negocios, reloj: () => [t, t], verificar: () => t ? undefined : lote(t) });
    await s.ronda();
    t = 90_000;
    assert.equal((await s.ronda()).causa, 'lote_invalido');
    assert.equal(s.estado().vigente, false);
});

test('D08 · el piloto avisa a 25 min, frena a 29 y mantiene su tope absoluto de sesión', async () => {
    let t = 0;
    const s = crearSupervisor({ negocios, preventivo: true, reloj: () => [t, t], verificar: () => lote(t) });
    assert.ok((await s.ronda()).aceptada);
    t = 1_499_999;
    assert.ok(s.estado().vigente && !s.estado().aviso);
    t++;
    assert.ok(s.estado().aviso);
    t = 1_739_999;
    assert.ok(s.estado().vigente);
    t++;
    assert.equal(s.estado().causa, 'parada_preventiva');
    assert.equal((await s.ronda()).aceptada, false);
    assert.throws(() => crearSupervisor({ negocios, rpoMinutos: 60, verificar: () => lote(t) }));
});

test('perfil de cinco minutos avisa a 240 s y no acepta un relevo recibido a los 290 s', async () => {
    let t = 0;
    const s = crearSupervisor({ negocios, rpoMinutos: 5, preventivo: true, reloj: () => [t, t], verificar() {
        const l = lote(t);
        if (t) t = 290_000;
        return l;
    } });
    assert.equal(s.estado().vigente, false);
    await s.ronda();
    t = 239_999;
    assert.equal(s.estado().aviso, false);
    t++;
    assert.ok(s.estado().aviso && s.estado().vigente);
    const r = await s.ronda();
    assert.equal(r.causa, 'parada_preventiva');
    assert(!r.aceptada && !r.vigente);
    assert.equal(r.cortes, 1);
    assert.equal(r.maximoMs, 290_000);
});

test('el tiempo de publicación cuenta hasta el relevo y la revocación lo interrumpe', async () => {
    for (const motivo of ['parada_preventiva', 'revocacion']) {
        let t = 0;
        const s = crearSupervisor({ negocios, preventivo: true, reloj: () => [t, t], verificar: () => lote(t),
            async publicar({ numero, vigente }) {
                assert.equal(s.estado().cortes, numero - 1);
                if (numero === 1) return;
                t = 1_739_999;
                assert.ok(vigente());
                assert.equal(s.estado().edadMs, t);
                if (motivo === 'revocacion') s.invalidar();
                else t++;
                assert(!vigente());
            }
        });
        assert.ok((await s.ronda()).aceptada);
        t = 180_000;
        const r = await s.ronda();
        assert(!r.aceptada && !r.vigente);
        assert.equal(r.causa, motivo);
        assert.equal(r.cortes, 1);
        assert.equal(r.maximoMs, t);
    }
});

test('un corte completo cada 90 s no extiende el límite de la ventana de 30 min', async () => {
    let t = 0;
    const s = crearSupervisor({ negocios, reloj: () => [t, t], verificar: () => lote(t) });
    assert.equal(s.estado().vigente, false);
    for (; t < 1_800_000; t += 90_000) {
        assert.ok((await s.ronda()).aceptada);
        assert.equal((await s.ronda()).aceptada, false);
    }
    assert.equal(s.estado().cortes, 20);
    assert.equal(s.estado().causa, 'vencida');
    assert.equal((await s.ronda()).vigente, false);
});

test('a cinco minutos una omisión no renueva el corte ni una copia tardía borra el incumplimiento', async () => {
    let t = 0;
    const s = crearSupervisor({ negocios, rpoMinutos: 5, reloj: () => [t, t], verificar() {
        if (t === 90_000) return null;
        const l = lote(t);
        if (t > 0) t = 300_001;
        return l;
    } });
    await s.ronda();
    t = 90_000;
    const omitida = await s.ronda();
    assert(!omitida.aceptada && omitida.vigente && omitida.edadMs === t);
    t = 300_000;
    assert.ok(s.estado().vigente);
    const tarde = await s.ronda();
    assert(!tarde.aceptada && !tarde.vigente && tarde.maximoMs === 300_001);
    assert.equal(s.estado().causa, 'antiguedad');
});

test('rechaza versiones repetidas, objetos incompletos, futuros y cortes cruzados', async () => {
    for (const cambiar of [
        l => l.pop(), l => { l[0].verificado = false; }, l => { l[1].esquema = 'v29'; },
        l => { l[1].corte++; }, l => { l[0].sha256 = ''; }, l => { l[1].base = l[2].base; },
        l => { l[1].version = l[0].version; }, l => { l[2].version = 'null'; },
        l => { l[2].version = 'aromas-0'; }, l => { l[1].corte--; }
    ]) {
        let t = 0;
        const s = crearSupervisor({ negocios, reloj: () => [t, t], verificar() {
            const l = lote(t);
            if (t > 0) cambiar(l);
            return l;
        } });
        await s.ronda();
        t = 90_000;
        assert.equal((await s.ronda()).causa, 'lote_invalido');
        assert.equal(s.estado().vigente, false);
    }
});

test('revocar durante una copia invalida el corte y su resultado tardío', async () => {
    let t = 0, terminar;
    const s = crearSupervisor({ negocios, reloj: () => [t, t], verificar: () =>
        t === 90_000 ? new Promise(resolve => { terminar = resolve; }) : lote(t) });
    await s.ronda();
    t = 90_000;
    const enCurso = s.ronda();
    s.invalidar();
    assert.equal(s.estado().vigente, false);
    assert.equal((await s.ronda()).aceptada, false);
    terminar(lote(t));
    assert.equal((await enCurso).vigente, false);
    assert.equal(s.estado().causa, 'revocacion');
    t += 2000;
    s.invalidar();
    assert.ok((await s.ronda()).vigente);
    assert.equal(s.estado().pausas, 1);
    assert.equal(s.estado().pausaMaximaMs, 2000);
    assert.equal(s.estado().maximoMs, 92000);
    s.cerrar();
    assert.equal(s.estado().vigente, false);
});

test('una invalidación no oculta un hueco superior a cinco minutos ni una cancelación', async () => {
    let t = 0;
    const s = crearSupervisor({ negocios, rpoMinutos: 5, reloj: () => [t, t], verificar: () => lote(t) });
    await s.ronda();
    t = 299_000;
    s.invalidar();
    t = 300_001;
    assert.equal((await s.siguiente()).causa, 'antiguedad');
    const otra = crearSupervisor({ negocios, reloj: () => [t, t], verificar: () => lote(t) });
    await otra.ronda();
    assert.equal((await otra.siguiente(AbortSignal.abort())).causa, 'cancelada');
});

test('reloj alterado, verificación fallida o cierre en curso detienen la validación', async () => {
    let t = 0;
    const s = crearSupervisor({ negocios, reloj: () => [t, 0], verificar: () => lote(t) });
    await s.ronda();
    t = 2000;
    assert.equal(s.estado().causa, 'reloj');
    const fallido = crearSupervisor({ negocios, verificar() { throw new Error('fallo simulado'); } });
    await assert.rejects(fallido.ronda(), /simulado/);
    assert.equal(fallido.estado().causa, 'fallo');
    const cerrado = crearSupervisor({ negocios, verificar() { cerrado.cerrar(); return lote(Date.now()); } });
    assert.equal((await cerrado.ronda()).aceptada, false);
});

test('cancelar mientras se restaura invalida la cobertura aunque el auxiliar entregue un corte', async () => {
    const controlador = new AbortController();
    let t = 0;
    const s = crearSupervisor({ negocios, reloj: () => [t, t], verificar({ signal }) {
        if (t) {
            controlador.abort();
            assert(signal.aborted);
            assert(!s.estado().vigente);
        }
        return lote(t);
    } });
    await s.ronda();
    t = 90_000;
    const estado = await s.siguiente(controlador.signal);
    assert(!estado.aceptada && !estado.vigente && estado.causa === 'cancelada');
    assert.equal(estado.cortes, 1);
});
