const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

function entorno(t) {
    const cwd = fs.mkdtempSync(path.join(tmpdir(), 'cajas-entorno-'));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const archivo = path.join(cwd, '.env.local');
    const ejecutar = (args, variables = {}) => spawnSync(process.execPath, args, {
        cwd, encoding: 'utf8', timeout: 15_000, env: { NODE_ENV: 'test', ...variables }
    });
    const sesion = (variables) => ejecutar([
        '-e', "require(process.argv[1]).verificarTokenSesion('invalido').catch(() => { process.exitCode = 1; });",
        require.resolve('../../server/lib/sesion')
    ], variables);
    const demo = () => ejecutar([require.resolve('../../scripts/seed_demo'), '--configure-only'], {
        CONTROL_DATABASE_URL: 'postgresql://ejemplo.invalid/control'
    });
    return { archivo, sesion, demo };
}

test('la sesión local crea un archivo privado y reutiliza el secreto entre procesos', (t) => {
    const { archivo, sesion } = entorno(t);
    const primera = sesion();
    assert.equal(primera.status, 0, primera.stderr);
    const contenido = fs.readFileSync(archivo, 'utf8');
    assert.match(contenido, /^SESSION_SECRET=[a-f0-9]{64}\n$/);
    assert.equal(sesion().status, 0);
    const fd = fs.openSync(archivo, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
        assert.equal(fs.fstatSync(fd).mode & 0o077, 0);
        assert.equal(fs.readFileSync(fd, 'utf8'), contenido);
    } finally {
        fs.closeSync(fd);
    }
});

test('producción exige el secreto en el entorno y nunca modifica el archivo local', (t) => {
    const { archivo, sesion } = entorno(t);
    assert.equal(sesion({ NODE_ENV: 'production' }).status, 1);
    assert.equal(fs.existsSync(archivo), false);
});

test('el resolver demo no crea un archivo si falta la configuración local', (t) => {
    const { archivo, demo } = entorno(t);
    const ausente = demo();
    assert.equal(ausente.status, 0, ausente.stderr);
    assert.equal(fs.existsSync(archivo), false);
});

test('el resolver demo actualiza el archivo existente y conserva el resto de los bytes', (t) => {
    const { archivo, demo } = entorno(t);
    const anterior = 'TENANT_DATABASE_URLS_JSON=' + JSON.stringify({ demo: 'x'.repeat(160) });
    fs.writeFileSync(archivo, '# Café\r\n' + anterior + '\r\nOTRO=valor\r\n', { flag: 'wx', mode: 0o600 });
    const actualizacion = demo();
    assert.equal(actualizacion.status, 0, actualizacion.stderr);
    const nuevo = 'TENANT_DATABASE_URLS_JSON={"demo":"postgresql://ejemplo.invalid/negocio_demo"}';
    assert.equal(fs.readFileSync(archivo, 'utf8'), '# Café\r\n' + nuevo + '\r\nOTRO=valor\r\n');
});

test('la sesión y el resolver demo dejan intacto el destino de un enlace', (t) => {
    const { archivo, sesion, demo } = entorno(t);
    const destino = path.join(path.dirname(archivo), 'destino');
    fs.writeFileSync(destino, '# Ejemplo');
    fs.symlinkSync(destino, archivo);
    assert.equal(sesion().status, 0);
    assert.equal(demo().status, 1);
    assert.equal(fs.readFileSync(destino, 'utf8'), '# Ejemplo');
});
