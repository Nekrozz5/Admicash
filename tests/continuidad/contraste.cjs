const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const fs = require('node:fs/promises');
const {
  comprobarPosicion, consultar, una, informar, desdeCopia, guardarCopia, restaurar, retirarDestino,
} = require('./replica.cjs');

// Contraste de laboratorio. No guarda credenciales, tokens, datos de contacto ni claves de dispositivos.
async function inventario([control, a, b]) {
  const registros = await consultar(control)(`
    SELECT tenant_id, slug, database_name, base_oid::text, estado, generacion_acceso, schema_version
    FROM control_tenants ORDER BY slug`);
  assert(registros.length === 2);
  const negocios = [];
  for (const [i, db] of [a, b].entries()) {
    const registro = registros[i];
    const q = consultar(db);
    const meta = await una(db, `SELECT current_database() nombre, oid::text identificador,
      (SELECT array_agg(version ORDER BY version) FROM schema_migrations) versiones
      FROM pg_database WHERE datname=current_database()`);
    assert(meta.identificador === registro.base_oid && meta.nombre === registro.database_name);
    assert(registro.slug === ['cafeteria', 'segunda-cafeteria'][i]);
    assert(registro.estado === 'activo' && Number(registro.schema_version) === 30);
    assert(isDeepStrictEqual(meta.versiones.map(Number), Array.from({ length: 30 }, (_, j) => j + 1)));
    const ventas = await q(`SELECT m.id, m.clave_venta, m.caja_id, m.usuario_id, m.estado, p.metodo_pago,
      round(m.monto::numeric*100)::int neto, round(p.monto::numeric*100)::int centavos
      FROM movimientos m LEFT JOIN movimientos_pagos p ON p.movimiento_id=m.id ORDER BY m.id, p.id`);
    const cajas = await q('SELECT id, usuario_id, caja_fisica_id, estado, monto_inicial FROM cajas ORDER BY id');
    const stock = await q('SELECT id, stock_actual FROM insumos ORDER BY id');
    const usuarios = await q('SELECT id, tenant_id, rol, activo FROM usuarios ORDER BY id');
    assert(usuarios.length > 0 && usuarios.every(u => u.tenant_id === registro.tenant_id));
    const dispositivos = await q('SELECT id, estado FROM dispositivos_pos ORDER BY id');
    negocios.push({ ventas, cajas, stock, usuarios, dispositivos });
  }
  return { registros, negocios };
}

const huella = valor => createHash('sha256').update(JSON.stringify(valor)).digest('hex');

function resumen(datos) {
  return {
    inventario: huella(datos),
    acceso: datos.negocios.map((n, i) => huella([datos.registros[i].generacion_acceso, n.usuarios, n.dispositivos])),
    pagos: datos.negocios.map(n => n.ventas.map(v => {
      assert(v.clave_venta && v.neto === v.centavos && v.metodo_pago === 'efectivo');
      return { clave: huella(v.clave_venta), centavos: v.centavos };
    })),
  };
}

async function confirmar(guardia, db, negocio, ticket, esperada) {
  const r = await una(db, `SELECT m.clave_venta, round(p.monto::numeric*100)::int centavos
    FROM movimientos m JOIN movimientos_pagos p ON m.id=p.movimiento_id WHERE m.id=$1`, [ticket]);
  assert(r.clave_venta && (!esperada || esperada === r.clave_venta));
  const s = await guardia.confirmar({ negocio, clave: huella(r.clave_venta), centavos: r.centavos });
  assert(s.disponible);
}

// Las escrituras del escenario son secuenciales. Los puntos se toman con ambas cajas en reposo.
async function registrar(origen, replica, revision, guardia) {
  const desde = Date.now();
  const inicio = performance.now();
  const posicion = desdeCopia ? await guardarCopia(origen[0], revision) : await comprobarPosicion(origen, replica[0]);
  const datos = await inventario(origen);
  const bases = desdeCopia ? await restaurar(revision, posicion) : replica;
  let copia;
  try {
    copia = await inventario(bases);
  } finally {
    if (desdeCopia) await retirarDestino(bases);
  }
  assert(isDeepStrictEqual(datos, copia));
  const fd = await fs.open('/lab/registro-' + revision + '.json', 'wx', 0o600);
  try {
    await fd.writeFile(JSON.stringify({ revision, posicion, datos }));
    await fd.sync();
  } finally {
    await fd.close();
  }
  const s = await guardia.contrastar(desde, resumen(datos), resumen(copia));
  assert(s.disponible);
  informar('registro_contrastado', { revision, ventas: datos.negocios.map(n => n.ventas.length), asientos: s.cabeza.n });
  return { revision, inicio, posicion, cabeza: s.cabeza };
}

async function leer(revision) {
  return JSON.parse(await fs.readFile('/lab/registro-' + revision + '.json', 'utf8'));
}

function coincide(ref, esperada, datos) {
  return Boolean(ref && ref.revision === esperada.revision && ref.posicion === esperada.posicion &&
    datos?.registros?.length === 2 && datos?.negocios?.length === 2 && isDeepStrictEqual(ref.datos, datos));
}

// Una copia anterior a la baja todavía contiene todos los pagos.
async function rechazarAnterior(esperada) {
  const anterior = await leer(2);
  const ultima = await leer(esperada.revision);
  const bases = await restaurar(2, anterior.posicion);
  try {
    const datos = await inventario(bases);
    assert(coincide(anterior, anterior, datos));
    assert(isDeepStrictEqual(resumen(datos).pagos, resumen(ultima.datos).pagos));
    assert(!isDeepStrictEqual(resumen(datos).acceso, resumen(ultima.datos).acceso));
    assert(!coincide(ultima, esperada, datos));
  } finally {
    await retirarDestino(bases);
  }
}

// La posición esperada se mantiene fuera de las dos bases. Una copia válida por sí sola no basta.
async function comprobarReferencias(esperada, bases) {
  const actual = await inventario(bases);
  const ultima = await leer(esperada.revision);
  const anterior = await leer(2);
  const sinPago = structuredClone(ultima);
  sinPago.datos.negocios[0].ventas = [];
  const sinBaja = structuredClone(ultima);
  sinBaja.datos.negocios[0].usuarios = anterior.datos.negocios[0].usuarios;
  const sinRevocacion = structuredClone(ultima);
  sinRevocacion.datos.registros = anterior.datos.registros;
  const parcial = structuredClone(ultima);
  parcial.datos.negocios[0].ventas[0].centavos--;
  const invalidas = [null, await leer(1), anterior, sinPago, sinBaja, sinRevocacion, parcial];
  assert(invalidas.every(ref => !coincide(ref, esperada, actual)));
  assert(coincide(ultima, esperada, actual));
  informar('referencias', { rechazadas: invalidas.length, vigente: true });
  return ultima;
}

module.exports = { inventario, registrar, comprobarReferencias, coincide, resumen, confirmar, rechazarAnterior };
