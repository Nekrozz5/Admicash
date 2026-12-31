const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { resolve } = require('node:path');

// Cada arranque tiene sus propios temporizadores y un entorno sin conexiones.
// Retenemos los ciclos antes de que puedan consultar el registro de negocios.
function arrancar(env) {
    return spawnSync(process.execPath, ['--input-type=module', '-e', `
        import { register } from './instrumentation.js';
        const pendientes = [];
        globalThis.setTimeout = globalThis.setInterval = (_, demora) => {
            pendientes.push(demora);
            return { unref() {} };
        };
        await register();
        await register();
        console.log(JSON.stringify(pendientes));
    `], {
        cwd: resolve(__dirname, '../..'),
        env: {
            NODE_ENV: 'production', NEXT_RUNTIME: 'nodejs', TRUST_PROXY: 'true',
            SESSION_SECRET: randomBytes(32).toString('hex'), REPORTE_DIARIO_MODO: 'off',
            ...env
        },
        encoding: 'utf8', timeout: 10000
    });
}

function tareas(env) {
    const resultado = arrancar(env);
    assert.equal(resultado.status, 0, resultado.stderr);
    return JSON.parse(resultado.stdout.trim().split('\n').at(-1));
}

test('la ventana privada del panel arranca sin programar tareas de los negocios', () => {
    assert.deepEqual(tareas({ PANEL_HABILITADO: 'true' }), []);
    assert.deepEqual(tareas({ PANEL_HABILITADO: 'true', REPORTE_DIARIO_MODO: 'interno' }), []);
});

test('el panel mantiene la validación de arranque de producción', () => {
    const resultado = arrancar({ PANEL_HABILITADO: 'true', SESSION_SECRET: '' });
    assert.equal(resultado.status, 1);
    assert.match(resultado.stderr, /SESSION_SECRET no está definido/);
});

test('el POS programa cierres y anomalías una sola vez y respeta el modo del reporte diario', () => {
    assert.deepEqual(tareas({}), [0, 0]);
    assert.deepEqual(tareas({ PANEL_HABILITADO: 'false' }), [0, 0]);
    assert.deepEqual(tareas({ PANEL_HABILITADO: 'false', REPORTE_DIARIO_MODO: 'interno' }), [0, 0, 0]);
});

test('el servidor compartido de desarrollo conserva las tareas del POS al habilitar el panel', () => {
    assert.deepEqual(tareas({ NODE_ENV: 'development', PANEL_HABILITADO: 'true' }), [0, 0]);
});
