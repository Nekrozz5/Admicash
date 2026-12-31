const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const { promisify } = require('node:util');
const { Pool } = require('pg');
const { expect } = require('@playwright/test');
const { exigirLaboratorio } = require('./lote.cjs');

const ejecutar = promisify(execFile);
const primario = '/lab/origen/db';
const replica = '/lab/replica/db';
assert(['replica', 'copia'].includes(process.env.D08_MODO));
const desdeCopia = process.env.D08_MODO === 'copia';
const informar = (paso, datos = {}) => console.log('CONTINUIDAD_C ' + JSON.stringify({ paso, ...datos }));
const consultar = pool => async (sql, params) => (await pool.query(sql, params)).rows;

function abrirBases(enReplica = false) {
  exigirLaboratorio();
  const mapa = JSON.parse(process.env.TENANT_DATABASE_URLS_JSON);
  const urls = [process.env.CONTROL_DATABASE_URL, mapa.cafeteria, mapa['segunda-cafeteria']];
  const base = new URL(process.env.POSTGRES_TEST_URL);
  const prefijo = new URL(urls[0]).pathname.match(/^\/(pos_f3_[a-f0-9]{20}_)0$/)?.[1];
  assert(prefijo && Object.keys(mapa).length === 2);
  return urls.map((cadena, indice) => {
    const url = new URL(base);
    url.pathname = '/' + prefijo + indice;
    assert(url.href === cadena);
    if (enReplica) url.searchParams.set('host', '/lab/replica/s');
    return new Pool({ connectionString: url.href, max: 2, connectionTimeoutMillis: 5000, idleTimeoutMillis: 500 });
  });
}

async function cerrar(bases) {
  await Promise.all(bases.filter(p => !p.ending).map(p => p.end()));
}

async function una(pool, sql, params) {
  const filas = await consultar(pool)(sql, params);
  assert(filas.length === 1);
  return filas[0];
}

async function pg(programa, args) {
  exigirLaboratorio();
  await ejecutar(programa, args, { timeout: 50000, env: { ...process.env, PGCONNECT_TIMEOUT: '5' } });
}

async function copiarOrigen(control, ruta) {
  exigirLaboratorio();
  assert(await fs.realpath('/lab/activo') === '/lab/origen/s');
  assert((await una(control, "SELECT current_setting('data_directory') AS dir")).dir === primario);
  await pg('pg_basebackup', ['-D', ruta, '-h', '/lab/origen/s', '-p', '55421',
    '--checkpoint=fast', '--wal-method=stream', '--no-password']);
  await pg('pg_verifybackup', [ruta]);
}

async function iniciarDestino() {
  await pg('pg_ctl', ['-D', replica, '-l', '/lab/replica/log', '-w', '-t', '40', '-o',
    "-c listen_addresses='' -c unix_socket_directories=/lab/replica/s -c unix_socket_permissions=0700 -c log_min_error_statement=panic -p 55421", 'start']);
}

async function prepararReplica(control) {
  assert(!desdeCopia);
  await copiarOrigen(control, replica);
  await fs.writeFile(replica + '/standby.signal', '', { flag: 'wx' });
  await fs.appendFile(replica + '/postgresql.auto.conf',
    "\nprimary_conninfo='host=/lab/origen/s port=55421 application_name=cajac connect_timeout=3'\n");
  await iniciarDestino();
  // Activar la espera después de la copia para que la réplica no espere por sí misma al promoverla.
  await fs.appendFile(primario + '/postgresql.conf',
    "\nsynchronous_standby_names='cajac'\nsynchronous_commit='remote_apply'\n");
  await pg('pg_ctl', ['-D', primario, 'reload']);
  await expect.poll(() => sincronizada(control), { timeout: 15000 }).toBe(true);
  informar('copia_verificada_y_replica_sincrona');
}

function rutaCopia(revision) {
  exigirLaboratorio();
  assert(desdeCopia && [1, 2, 3].includes(revision));
  return '/lab/copia-' + revision;
}

async function guardarCopia(control, revision) {
  const { posicion } = await una(control, 'SELECT pg_current_wal_flush_lsn()::text posicion');
  await copiarOrigen(control, rutaCopia(revision));
  return posicion;
}

// Cada arranque modifica su propio directorio. Nunca arrancar sobre el respaldo.
async function restaurar(revision, posicion) {
  const ruta = rutaCopia(revision);
  assert(await fs.realpath('/lab/activo') === '/lab/origen/s');
  assert(!existsSync(replica) && !existsSync('/lab/replica/s/.s.PGSQL.55421'));
  await pg('cp', ['-a', '--reflink=never', '--', ruta, replica]);
  await pg('pg_verifybackup', [replica]);
  assert(!existsSync(replica + '/standby.signal') && !existsSync(replica + '/recovery.signal'));
  await iniciarDestino();
  const bases = abrirBases(true);
  try {
    const fila = await una(bases[0], `SELECT NOT pg_is_in_recovery()
      AND current_setting('data_directory')='/lab/replica/db' AND current_setting('listen_addresses')=''
      AND pg_last_wal_replay_lsn() >= $1::pg_lsn AS ok`, [posicion]);
    assert(fila.ok);
    return bases;
  } catch (error) {
    await cerrar(bases);
    throw error;
  }
}

async function retirarDestino(bases) {
  exigirLaboratorio();
  assert(desdeCopia && await fs.realpath('/lab/activo') === '/lab/origen/s');
  await cerrar(bases);
  await pg('pg_ctl', ['-D', replica, '-w', '-t', '40', '-m', 'fast', 'stop']);
  assert(!existsSync(replica + '/postmaster.pid') && !existsSync('/lab/replica/s/.s.PGSQL.55421'));
  const dir = await fs.mkdtemp('/lab/retirada-');
  await fs.rename(replica, dir + '/db');
}

async function sincronizada(control) {
  const fila = await una(control, `SELECT count(*)::int n FROM pg_stat_replication
    WHERE application_name='cajac' AND state='streaming' AND sync_state='sync'
    AND current_setting('synchronous_commit')='remote_apply'`);
  return fila.n === 1;
}

async function reproducida(controlReplica, posicion) {
  const fila = await una(controlReplica, `SELECT pg_is_in_recovery()
    AND pg_last_wal_replay_lsn() >= $1::pg_lsn AS ok`, [posicion]);
  return fila.ok;
}

async function comprobarPosicion(origen, controlReplica) {
  for (const db of origen) {
    const fila = await una(db, `SELECT current_setting('synchronous_commit')='remote_apply'
      AND current_setting('fsync')='on' AND current_setting('synchronous_standby_names')='cajac' AS ok`);
    assert(fila.ok);
  }
  const { posicion } = await una(origen[0], 'SELECT pg_current_wal_flush_lsn()::text posicion');
  await expect.poll(() => reproducida(controlReplica, posicion)).toBe(true);
  assert(await sincronizada(origen[0]));
  return posicion;
}

function exigirOrigenDetenido() {
  assert(!existsSync(primario + '/postmaster.pid') && !existsSync('/lab/origen/s/.s.PGSQL.55421'));
}

async function detenerOrigen() {
  if (desdeCopia) assert(!existsSync(replica) && !existsSync('/lab/replica/s/.s.PGSQL.55421'));
  await pg('pg_ctl', ['-D', primario, '-w', '-t', '40', '-m', 'immediate', 'stop']);
  exigirOrigenDetenido();
}

async function promover() {
  exigirOrigenDetenido();
  if (!desdeCopia) await pg('pg_ctl', ['-D', replica, '-w', '-t', '40', 'promote']);
  await fs.symlink('/lab/replica/s', '/lab/nuevo');
  await fs.rename('/lab/nuevo', '/lab/activo');
}

module.exports = {
  abrirBases, cerrar, consultar, una, informar, prepararReplica, comprobarPosicion, reproducida,
  detenerOrigen, exigirOrigenDetenido, promover, desdeCopia, guardarCopia, restaurar, retirarDestino,
};
