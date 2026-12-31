const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdtemp } = require('node:fs/promises');
const { isDeepStrictEqual } = require('node:util');
const { test, expect } = require('@playwright/test');
const {
  iniciarCajero, abrirTurnoEnPos, elegirProducto, abrirCobro, consultarStock, productos, confirmarVenta,
} = require('../e2e/helpers/ciclo-comercial');
const { iniciarWeb, hosts, puertoWeb } = require('./lote.cjs');
const {
  abrirBases, cerrar, consultar, una, informar, prepararReplica, reproducida,
  detenerOrigen, exigirOrigenDetenido, promover, desdeCopia, restaurar,
} = require('./replica.cjs');
const {
  inventario, registrar, comprobarReferencias, coincide, resumen, confirmar, rechazarAnterior,
} = require('./contraste.cjs');
const { iniciarAdmision, comprobarDiario } = require('../../scripts/lib/admision-ensayo');
const { limiteMs, rtoMs } = require('../../scripts/lib/objetivos-recuperacion').objetivos();

const especial = { ...productos.mixto, precio: 26 };

async function sesionDe(pagina) {
  const cookies = await pagina.context().cookies(pagina.url());
  const sesion = cookies.find(c => c.name === 'pos_session');
  assert(Boolean(sesion?.value));
  return sesion.value;
}

// Únicamente dos hosts sintéticos del servidor local. No imprimir cabeceras ni respuestas.
async function verificarSesion(playwright, indice, valor, activa) {
  const { host, origin } = new URL(hosts[indice]);
  const api = await playwright.request.newContext({
    baseURL: 'http://127.0.0.1:' + puertoWeb,
    extraHTTPHeaders: { host, origin, cookie: 'pos_session=' + valor },
  });
  try {
    const r = await api.get('/api/caja', { maxRedirects: 0 });
    assert(r.status() === 200);
    const datos = await r.json();
    if (activa) {
      assert(datos.usuarioSesion?.id && datos.cajaAbierta?.estado === 'abierta');
      return String(datos.usuarioSesion.id);
    }
    assert(datos.usuarioSesion === null && !datos.cajaAbierta);
    assert(datos.movimientos.length === 0 && datos.productos.length === 0);
  } finally {
    await api.dispose();
  }
}

async function verificarAislamiento(playwright, paginas, bases) {
  const antes = await inventario(bases);
  const [a, b] = await Promise.all(paginas.map(sesionDe));
  const usuarioA = await verificarSesion(playwright, 0, a, true);
  const usuarioB = await verificarSesion(playwright, 1, b, true);
  assert(usuarioA === usuarioB);
  await verificarSesion(playwright, 1, a, false);
  await verificarSesion(playwright, 0, b, false);
  await verificarSesion(playwright, 0, a, true);
  await verificarSesion(playwright, 1, b, true);
  assert(isDeepStrictEqual(antes, await inventario(bases)));
  informar('aislamiento', { sentidos: 2, idsLocalesIguales: true });
  return [a, b];
}

function borrador(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const abrir = indexedDB.open('pos-espera-v1', 1);
    abrir.onerror = () => reject(abrir.error);
    abrir.onsuccess = () => {
      const db = abrir.result;
      const tx = db.transaction('borradores');
      const filas = tx.objectStore('borradores').getAll();
      tx.oncomplete = () => {
        db.close();
        resolve(filas.result.length === 1 ? filas.result[0] : null);
      };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }));
}

async function cobrar(guardia, page, db, negocio) {
  await elegirProducto(page, productos.efectivo);
  const cobro = await abrirCobro(page, 25);
  await cobro.getByRole('button', { name: 'Efectivo', exact: true }).click();
  const ticket = await guardia.ejecutar({ tipo: 'cobro', negocio, centavos: 2500 },
    () => confirmarVenta(page, cobro, 'efectivo', 25));
  await confirmar(guardia, db, negocio, ticket);
}

async function perderRespuesta(page, guardia) {
  await elegirProducto(page, especial);
  await page.getByRole('button', { name: 'Poner en espera', exact: true }).click();
  const guardar = page.getByRole('dialog', { name: 'Poner pedido en espera' });
  await guardar.getByLabel('Alias (opcional)').selectOption('Mesa 6');
  await guardar.getByRole('button', { name: 'Guardar en espera' }).click();
  await expect(guardar).toBeHidden();
  await page.getByRole('button', { name: 'Ventas en espera (1)', exact: true }).click();
  await page.getByRole('dialog', { name: 'Ventas en espera' }).getByRole('button', { name: 'Recuperar' }).click();
  await page.getByRole('button', { name: 'Aceptar y recuperar' }).click();
  const cobro = await abrirCobro(page, especial.precio);
  let acciones = 0;
  page.on('request', r => { if (r.headers()['next-action']) acciones++; });
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      if (!new Headers(args[1]?.headers).has('Next-Action')) return original(...args);
      await (await original(...args)).arrayBuffer();
      throw new TypeError('Respuesta perdida');
    };
  });
  await guardia.ejecutar({ tipo: 'cobro', negocio: 'A', centavos: 2600 },
    () => cobro.getByRole('button', { name: 'Confirmar Cobro (EFECTIVO)' }).click());
  assert(!(await guardia.estado()).disponible);
  await expect(cobro.getByText(/Cobro en revisión/)).toBeVisible();
  await expect(cobro.getByRole('button', { name: /Confirmar Cobro/ })).toHaveCount(0);
  const fila = await borrador(page);
  assert(acciones === 1 && fila?.estado === 'en_revision' && fila.intento?.claveVenta);
  return { fila, envios: () => acciones };
}

async function comprobarCobro(db, turno, fila) {
  const mov = await una(db, `SELECT m.id, m.tipo_comprobante, p.monto, p.metodo_pago,
    (SELECT count(*)::int FROM movimientos_insumos WHERE movimiento_id=m.id
      AND tipo='consumo_venta' AND cantidad=1) consumos,
    (SELECT count(*)::int FROM solicitudes_fiscales WHERE movimiento_id=m.id) fiscales
    FROM movimientos m JOIN movimientos_pagos p ON m.id=p.movimiento_id
    WHERE m.clave_venta=$1 AND m.caja_id=$2`, [fila.intento.claveVenta, turno]);
  assert(mov.tipo_comprobante === 'recibo' && Number(mov.monto) === especial.precio);
  assert(mov.metodo_pago === 'efectivo' && mov.consumos === 1 && mov.fiscales === 0);
  assert(Number(await consultarStock(consultar(db), especial)) === 9);
  return mov.id;
}

async function comprobarSaldo(db, turno, centavos, ventas, stockCafe) {
  const r = await una(db, `SELECT count(*)::int cantidad, count(distinct m.clave_venta)::int claves,
    sum(round(p.monto::numeric*100))::int total, sum(round(m.monto::numeric*100))::int neto
    FROM movimientos m JOIN cajas c ON c.id=m.caja_id JOIN movimientos_pagos p ON m.id=p.movimiento_id
    WHERE m.caja_id=$1 AND c.estado='abierta' AND c.monto_inicial=100`, [turno]);
  assert(r.cantidad === ventas && r.claves === ventas && r.total === centavos && r.neto === centavos);
  assert((await una(db, 'SELECT count(*)::int n FROM movimientos')).n === ventas);
  assert((await una(db, 'SELECT count(*)::int n FROM movimientos_pagos')).n === ventas);
  assert((await una(db, 'SELECT count(*)::int n FROM cajas')).n === 1);
  assert(Number(await consultarStock(consultar(db), productos.efectivo)) === stockCafe);
}

test('recuperar dos cajas sin el primario y conciliar una venta en revisión', async ({ browser, playwright }) => {
  test.setTimeout(240000);
  const fuente = abrirBases();
  const [control, a, b] = fuente;
  let lectura = desdeCopia ? [] : abrirBases(true);
  let destino = [];
  let apagar;
  const diario = await mkdtemp('/lab/diario-');
  const guardia = iniciarAdmision(diario);
  const perfiles = [];
  try {
    assert(!(await guardia.estado()).disponible);
    assert((await control.query(`UPDATE control_tenants SET schema_version=30
      WHERE estado='activo' AND slug IN ('cafeteria','segunda-cafeteria')`)).rowCount === 2);
    assert((await a.query('UPDATE productos SET precio=$1 WHERE nombre=$2',
      [especial.precio, especial.nombre])).rowCount === 1);
    if (!desdeCopia) await prepararReplica(control);
    apagar = await iniciarWeb(playwright);
    const paginas = [];
    for (const baseURL of hosts) {
      const contexto = await browser.newContext({ baseURL });
      perfiles.push(contexto);
      const pagina = await contexto.newPage();
      await iniciarCajero(pagina, playwright, baseURL);
      await abrirTurnoEnPos(pagina, '100');
      paginas.push(pagina);
    }
    const [cajaA, cajaB] = paginas;
    const turno = (await una(a, "SELECT id FROM cajas WHERE estado='abierta'")).id;
    assert(turno === (await una(b, "SELECT id FROM cajas WHERE estado='abierta'")).id);
    const [viejaA, vigenteB] = await verificarAislamiento(playwright, paginas, fuente);
    await registrar(fuente, lectura, 1, guardia);

    await cobrar(guardia, cajaB, b, 'B');
    await comprobarSaldo(b, turno, 2500, 1, 9);
    const { fila, envios } = await perderRespuesta(cajaA, guardia);
    const ticket = await comprobarCobro(a, turno, fila);
    await confirmar(guardia, a, 'A', ticket, fila.intento.claveVenta);
    await comprobarSaldo(a, turno, 2600, 1, 10);
    await registrar(fuente, lectura, 2, guardia);

    // La cuenta de administración y la sesión del cajero se revocan por mecanismos distintos.
    const prevista = await inventario(fuente);
    prevista.negocios[0].usuarios.find(u => u.rol === 'admin').activo = 0;
    const generacion = randomUUID();
    prevista.registros[0].generacion_acceso = generacion;
    await guardia.ejecutar({ tipo: 'baja', negocio: 'A', acceso: resumen(prevista).acceso[0] }, async () => {
      assert(!(await guardia.estado()).disponible);
      assert((await a.query("UPDATE usuarios SET activo=0 WHERE rol='admin' AND activo=1")).rowCount === 1);
      assert((await control.query(`UPDATE control_tenants SET generacion_acceso=$1
        WHERE slug='cafeteria' AND estado='activo'`, [generacion])).rowCount === 1);
    });
    await verificarSesion(playwright, 0, viejaA, false);
    await verificarSesion(playwright, 1, vigenteB, true);
    const esperada = await registrar(fuente, lectura, 3, guardia);
    const inicio = performance.now();
    assert(!(await guardia.incidente(esperada.cabeza)).disponible);
    const transcurrido = () => Math.round(performance.now() - inicio);
    const edad = Math.ceil(inicio - esperada.inicio);
    assert(edad <= limiteMs);
    await apagar();
    apagar = null;
    await cerrar(fuente);
    await detenerOrigen();
    informar('origen_y_web_detenidos', { ms: transcurrido(), edadUltimoContrasteMs: edad });

    if (desdeCopia) {
      await rechazarAnterior(esperada);
      assert(!(await guardia.estado()).disponible);
      informar('copia_sin_baja_rechazada', { ms: transcurrido() });
      lectura = await restaurar(esperada.revision, esperada.posicion);
    }
    const referencia = await comprobarReferencias(esperada, lectura);
    assert(!(await guardia.estado()).disponible);
    if (!desdeCopia) assert(await reproducida(lectura[0], esperada.posicion));
    await cerrar(lectura);
    await promover();
    destino = abrirBases();
    const [nuevoControl, nuevaA, nuevaB] = destino;
    assert((await una(nuevoControl, `SELECT NOT pg_is_in_recovery()
      AND current_setting('data_directory')='/lab/replica/db' AND current_setting('listen_addresses')='' AS ok`)).ok);
    assert(coincide(referencia, esperada, await inventario(destino)));
    const venta = await comprobarCobro(nuevaA, turno, fila);
    await comprobarSaldo(nuevaB, turno, 2500, 1, 9);
    assert((await una(nuevaA, "SELECT activo FROM usuarios WHERE rol='admin'")).activo === 0);
    informar(desdeCopia ? 'copia_restaurada_y_verificada' : 'replica_verificada',
      { ms: transcurrido(), ventasConservadas: 2 });

    apagar = await iniciarWeb(playwright);
    informar('web_reiniciada', { ms: transcurrido() });
    await verificarSesion(playwright, 0, viejaA, false);
    await verificarSesion(playwright, 1, vigenteB, true);
    await cajaA.goto('/caja/pos');
    await expect(cajaA.getByText('Iniciar Sesión en Caja', { exact: true })).toBeVisible({ timeout: 20000 });
    assert((await borrador(cajaA))?.estado === 'en_revision');
    await cajaA.getByLabel('Selecciona tu Usuario').selectOption({ label: 'Cajero E2E' });
    await cajaA.getByLabel('PIN / Contraseña').fill(process.env.POS_E2E_PIN);
    await cajaA.getByRole('button', { name: 'Ingresar a Caja' }).click();
    await expect(cajaA.getByText('Catálogo de Productos', { exact: true })).toBeVisible();
    await expect.poll(async () => (await borrador(cajaA))?.estado).toBe('confirmado');
    const confirmado = await borrador(cajaA);
    assert(confirmado.intento?.claveVenta === fila.intento.claveVenta && confirmado.id === fila.id);
    assert(confirmado.contenido === null && String(confirmado.movimientoId) === String(venta));
    assert(envios() === 1);
    await cajaB.goto('/caja/pos');
    await expect(cajaB.getByText('Catálogo de Productos', { exact: true })).toBeVisible();
    const [nuevaSesion] = await verificarAislamiento(playwright, paginas, destino);
    assert(nuevaSesion !== viejaA && coincide(referencia, esperada, await inventario(destino)));
    informar('conciliado', { ms: transcurrido(), envios: envios(), pagoBs: 26 });

    assert((await guardia.recuperada(resumen(await inventario(destino)))).disponible);
    await cobrar(guardia, cajaA, nuevaA, 'A');
    assert(envios() === 2);
    await comprobarSaldo(nuevaA, turno, 5100, 2, 9);
    await comprobarSaldo(nuevaB, turno, 2500, 1, 9);
    informar('nuevo_cobro_A', { ms: transcurrido() });
    await cobrar(guardia, cajaB, nuevaB, 'B');
    await comprobarSaldo(nuevaB, turno, 5000, 2, 8);
    await comprobarSaldo(nuevaA, turno, 5100, 2, 9);
    await comprobarCobro(nuevaA, turno, fila);
    await verificarSesion(playwright, 0, viejaA, false);
    exigirOrigenDetenido();
    const final = await guardia.estado();
    assert(final.disponible && final.cabeza.n === 14);
    assert(Number.isInteger(final.recuperacionMs) && final.recuperacionMs > 0 && final.recuperacionMs <= rtoMs);
    comprobarDiario(diario, final.cabeza);
    informar('diario_verificado', { asientos: final.cabeza.n, cobros: 4, bajas: 1, recuperacionMs: final.recuperacionMs });
    assert(transcurrido() <= rtoMs);
    informar('verificado', { ms: transcurrido(), ventas: [2, 2], pagos: [2, 2], bs: [51, 50], stockCafe: [9, 8] });
  } finally {
    guardia.cerrar();
    await Promise.all(perfiles.map(p => p.close()));
    if (apagar) await apagar();
    await cerrar([...fuente, ...lectura, ...destino]);
  }
});
