const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { randomBytes, randomInt } = require('node:crypto');
const { fork, spawn } = require('node:child_process');
const { once } = require('node:events');
const { conBasesPostgres, contextoOperativo } = require('../postgres-fixture');
const { cerrarPoolsPostgres } = require('../../database/postgres');
const { ejecutarMigracionesControl, ejecutarMigracionesPlataforma } = require('../../database/migraciones-control');
const { ejecutarMigracionesEnPool } = require('../../database/migraciones-tenant');
const { crearTenant } = require('../../server/tenancy/tenant-registry');
const { ejecutarConContextoTenant } = require('../../server/repositories/db');
const { crearUsuario } = require('../../server/repositories/auth.repo');
const { prepararDatosComerciales } = require('../e2e/helpers/datos-comerciales');

const negocios = ['cafeteria', 'segunda-cafeteria'];
const puertoWeb = '34573';
const hosts = negocios.map(slug => 'http://' + slug + '.localhost:' + puertoWeb);

function exigirLaboratorio() {
  assert(process.cwd() === '/lab/app' && process.env.HOME === '/lab/home' && process.getuid() !== 0);
  assert(/ \/lab .* - tmpfs /.test(readFileSync('/proc/self/mountinfo', 'utf8')));
  const u = new URL(process.env.POSTGRES_TEST_URL);
  assert(!u.hostname && u.protocol === 'postgresql:' && u.pathname === '/postgres');
  assert(u.searchParams.get('host') === '/lab/activo' && u.searchParams.get('port') === '55421');
  assert([...u.searchParams.keys()].join(',') === 'host,port,user,sslmode');
}

// El proceso de Chromium sobrevive al servidor de Next y conserva ambos perfiles.
async function iniciarWeb(playwright) {
  exigirLaboratorio();
  const web = fork(require.resolve('../postgres-fixture'), ['--servidor-e2e'], {
    env: { ...process.env, NODE_ENV: 'development' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const cerrado = once(web, 'exit');
  async function detener() {
    if (web.connected) web.disconnect();
    await cerrado;
  }
  try {
    const puerto = await Promise.race([
      once(web, 'message', { signal: AbortSignal.timeout(90000) }).then(([n]) => n),
      cerrado.then(() => { throw new Error('El servidor terminó al arrancar.'); }),
    ]);
    assert(String(puerto) === puertoWeb);
    const api = await playwright.request.newContext({
      baseURL: 'http://127.0.0.1:' + puertoWeb,
      extraHTTPHeaders: { host: new URL(hosts[0]).host },
    });
    try {
      for (const ruta of ['/caja/pos', '/api/caja', '/api/health']) {
        const respuesta = await api.get(ruta, { maxRedirects: 0 });
        assert(respuesta.ok());
      }
    } finally {
      await api.dispose();
    }
    return detener;
  } catch (error) {
    await detener();
    throw error;
  }
}

async function ejecutar() {
  exigirLaboratorio();
  return conBasesPostgres(['control', ...negocios], async (pools, plan) => {
    process.env.CONTROL_DATABASE_URL = plan.control.url;
    await ejecutarMigracionesControl();
    await ejecutarMigracionesPlataforma();
    const generar = () => randomBytes(32).toString('hex');
    const env = {
      ...process.env, TENANCY_MODE: 'AWS_MULTI_TENANT', TENANT_HOST_SUFFIX: 'localhost',
      PG_POOL_MAX: '3', PG_POOL_IDLE_TIMEOUT_MS: '100',
      TENANT_DATABASE_URL: plan.cafeteria.url,
      TENANT_DATABASE_URLS_JSON: JSON.stringify(Object.fromEntries(negocios.map(s => [s, plan[s].url]))),
      SESSION_SECRET: generar(), PANEL_SESSION_KEY: generar(), PANEL_TOTP_KEY_V1: generar(),
      POS_E2E_CLAVE: 'A1' + generar(), POS_E2E_PIN: String(randomInt(1000, 10000)),
      POS_E2E_PORT: puertoWeb, POS_E2E_BOUND_PORT: puertoWeb,
    };
    for (const slug of negocios) {
      const db = pools[slug];
      const tenant = await crearTenant({ nombre: slug, slug, databaseName: plan[slug].base });
      if (slug === negocios[0]) env.POS_E2E_TENANT_ID = tenant.tenant_id;
      await ejecutarMigracionesEnPool(db);
      await ejecutarConContextoTenant(contextoOperativo(db, slug, tenant.tenant_id), async () => {
        await crearUsuario('Propietario E2E', env.POS_E2E_CLAVE, 'propietario');
        await crearUsuario('Administrador E2E', env.POS_E2E_CLAVE, 'admin');
        await crearUsuario('Cajero E2E', env.POS_E2E_PIN, 'user');
      });
      await prepararDatosComerciales(db);
    }
    await cerrarPoolsPostgres();
    const prueba = spawn(process.execPath, [
      require.resolve('@playwright/test/cli'), 'test', '-c', 'tests/continuidad/playwright.config.cjs', '--retries=0',
    ], { env, stdio: 'inherit' });
    const [codigo] = await once(prueba, 'close');
    return codigo ?? 1;
  }, { max: 1, idleTimeoutMillis: 500 });
}

if (require.main === module) {
  ejecutar().then(codigo => { process.exitCode = codigo; }).catch(() => {
    console.error('FALLO_C preparación o limpieza del laboratorio');
    process.exitCode = 1;
  });
}
module.exports = { exigirLaboratorio, iniciarWeb, hosts, puertoWeb };
