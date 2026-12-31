const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { generateKeyPairSync, randomUUID } = require('node:crypto');
const { setTimeout: esperar } = require('node:timers/promises');
const { Client } = require('pg');
const bcrypt = require('bcryptjs');
const { generateSync, generateSecret } = require('otplib');
const { conBasesPostgres } = require('../postgres-fixture');
const { ejecutarMigracionesControl, ejecutarMigracionesPlataforma } = require('../../database/migraciones-control');
const { aleatorio, resumen, cifrarFactor, verificarFactor } = require('../../server/lib/sesion-plataforma');
const { ejecutar } = require('../../scripts/custodia-plataforma');
const { firmar } = require('../../scripts/firmar-custodia');

const opciones = { skip: !process.env.POSTGRES_TEST_URL && 'Requiere PostgreSQL aislado' };
const origen = 'https://panel.ejemplo.test';

function cli(archivo, args, datos, env) {
    const res = spawnSync(process.execPath, [archivo, ...args], {
        encoding: 'utf8', env, input: JSON.stringify(datos), timeout: 15000
    });
    assert.equal(res.status, 0);
    assert.equal(res.stderr.length, 0);
    return res.stdout;
}

async function escenario(estado, probar) {
    await conBasesPostgres(['control'], async ({ control }, plan) => {
        const { privateKey, publicKey } = generateKeyPairSync('ed25519');
        const privada = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
        const { rows: [r] } = await control.query('SELECT current_user AS rol');
        Object.assign(process.env, {
            NODE_ENV: 'test', CONTROL_DATABASE_URL: plan.control.url, TENANCY_MODE: 'AWS_MULTI_TENANT',
            PANEL_HABILITADO: 'false', PANEL_ORIGEN: origen, TENANT_HOST_SUFFIX: 'ejemplo.test',
            PANEL_ROL_CUSTODIA: r.rol, PANEL_SESSION_KEY: aleatorio(), PANEL_TOTP_KEY_V1: aleatorio(),
            PANEL_CUSTODIA_PUBLICA: publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
        });
        await ejecutarMigracionesControl();
        await ejecutarMigracionesPlataforma();
        const id = randomUUID();
        const destino = { base: plan.control.base, titular: id, origen };
        const password = aleatorio();
        const hash = await bcrypt.hash(password, 12);
        const permisos = ['sesion', 'negocios.leer'];
        await control.query("INSERT INTO plataforma_identidad (id,usuario,estado,password_hash,permisos,factor,ultimo_paso) " +
            "VALUES ($1,'titular-ficticio',$2,$3,$4,$5,$6)",
        [id, estado, hash, permisos, estado === 'activa' ? cifrarFactor(id, generateSecret()) : null,
            estado === 'activa' ? 1 : null]);
        if (estado === 'activa') {
            await control.query('INSERT INTO plataforma_sesiones (actor,resumen,mfa_en,actividad_en) VALUES ($1,$2,now(),now())',
                [id, aleatorio()]);
            await control.query('INSERT INTO plataforma_reservas (actor,resumen) VALUES ($1,$2)', [id, aleatorio()]);
        }
        await control.query("INSERT INTO plataforma_retos (actor,resumen,fase,expira_en,factor) " +
            "VALUES ($1,$2,'reinscripcion',now()+interval '5 minutes',$3)", [id, aleatorio(), cifrarFactor(id, generateSecret())]);
        const cuenta = async () => {
            const { rows } = await control.query('SELECT *, (SELECT count(*)::int FROM plataforma_sesiones WHERE revocada_en IS NULL) AS sesiones, ' +
                '(SELECT count(*)::int FROM plataforma_reservas WHERE consumido_en IS NULL AND invalidado_en IS NULL) AS disponibles, ' +
                '(SELECT count(*)::int FROM plataforma_retos WHERE consumido_en IS NULL) AS retos FROM plataforma_identidad');
            assert.equal(rows.length, 1);
            assert.ok(rows[0].id === id && rows[0].password_hash === hash);
            assert.deepEqual(rows[0].permisos, permisos);
            return rows[0];
        };
        const solicitar = async () => {
            const solicitud = await ejecutar('--solicitar', destino);
            assert.ok(solicitud);
            return firmar({ solicitud, privada, destino: { ...destino, bloqueo: solicitud.bloqueo } });
        };
        await probar({ destino, password, privada, cuenta, control, solicitar });
    });
}

async function confirmar(autorizacion, password) {
    const resto = Date.now() % 30000;
    if (resto > 26000) await esperar(30100 - resto);
    return { autorizacion, password, codigo: generateSync({ secret: autorizacion.semilla }) };
}

test('PANEL-001 · tuberías, bloqueo y recuperación sin conceder sesión ni cambiar permisos', opciones, () =>
    escenario('activa', async ({ destino, password, privada, cuenta, control }) => {
        const script = 'scripts/custodia-plataforma.js';
        assert.equal(await ejecutar('--solicitar', destino), false);
        assert.equal(await ejecutar('--bloquear', { ...destino, titular: randomUUID() }), false);
        assert.equal(await ejecutar('--bloquear', { ...destino, base: 'otra' }), false);
        process.env.PANEL_HABILITADO = 'true';
        assert.equal(await ejecutar('--bloquear', destino), false);
        process.env.PANEL_HABILITADO = 'false';
        const rol = process.env.PANEL_ROL_CUSTODIA;
        process.env.PANEL_ROL_CUSTODIA = 'otro-rol';
        assert.equal(await ejecutar('--bloquear', destino), false);
        process.env.PANEL_ROL_CUSTODIA = rol;
        assert.equal((await cuenta()).sesiones, 1);
        assert.equal(cli(script, ['--bloquear'], destino, process.env), 'Operación completada.\n');
        const bloqueada = await cuenta();
        assert.deepEqual([bloqueada.estado, bloqueada.factor, bloqueada.sesiones, bloqueada.disponibles, bloqueada.retos],
            ['bloqueada', null, 0, 0, 0]);
        const solicitud = JSON.parse(cli(script, ['--solicitar'], destino, process.env));
        assert.equal(await ejecutar('--solicitar', destino), false);
        const { rows: [registro] } = await control.query("SELECT id FROM plataforma_eventos WHERE operacion='bloquear'");
        const autorizacion = JSON.parse(cli('scripts/firmar-custodia.js', [], {
            privada, solicitud, destino: { ...destino, bloqueo: registro.id }
        }, {}));
        assert.ok(!JSON.stringify(autorizacion).includes(privada));
        const datos = await confirmar(autorizacion, password);
        assert.equal(cli(script, ['--confirmar'], datos, process.env), 'Operación completada.\n');
        const activa = await cuenta();
        assert.deepEqual([activa.estado, activa.sesiones, activa.disponibles, activa.retos], ['activa', 0, 8, 0]);
        const paso = Number(activa.ultimo_paso);
        assert.equal(verificarFactor(activa.id, activa.factor, datos.codigo, paso, paso * 30000), null);
        const siguiente = generateSync({ secret: autorizacion.semilla, epoch: (paso + 1) * 30 });
        assert.equal(verificarFactor(activa.id, activa.factor, siguiente, paso, (paso + 1) * 30000), paso + 1);
        const { rows } = await control.query('SELECT resumen FROM plataforma_reservas WHERE invalidado_en IS NULL');
        assert.ok(autorizacion.reservas.every(v => rows.some(f => f.resumen === resumen(origen, 'reserva', v))));
        assert.equal(await ejecutar('--confirmar', datos), false);
        const auditoria = await control.query('SELECT * FROM plataforma_eventos ORDER BY instante');
        assert.deepEqual(auditoria.rows.map(x => [x.operacion, x.resultado, x.motivo]), [
            ['bloquear', 'aceptado', 'custodia'],
            ['custodia.solicitar', 'aceptado', 'custodia'],
            ['custodia.solicitar', 'rechazado', 'limite'],
            ['custodia.confirmar', 'aceptado', 'custodia'],
            ['custodia.confirmar', 'rechazado', 'vigencia']
        ]);
        assert.ok(auditoria.rows.slice(1).every(x => x.correlacion === registro.id));
        const log = JSON.stringify(auditoria.rows);
        for (const valor of [password, privada, autorizacion.semilla, autorizacion.firma, solicitud.reto, ...autorizacion.reservas]) {
            assert.ok(!log.includes(valor));
        }
    }));

test('PANEL-001 · rechazo de firma, contraseña y factor. Consumo único y límite por titular', opciones, () =>
    escenario('activa', async ({ destino, password, cuenta, solicitar }) => {
        assert.ok(await ejecutar('--bloquear', destino));
        for (const error of ['firma', 'password', 'codigo']) {
            const autorizacion = await solicitar();
            const valida = await confirmar(autorizacion, password);
            const datos = structuredClone(valida);
            if (error === 'firma') datos.autorizacion.semilla = generateSecret();
            if (error === 'password') datos.password = aleatorio();
            if (error === 'codigo') datos.codigo = String((Number(valida.codigo) + 1) % 1000000).padStart(6, '0');
            assert.equal(await ejecutar('--confirmar', datos), false);
            assert.equal(await ejecutar('--confirmar', valida), false);
            const c = await cuenta();
            assert.deepEqual([c.estado, c.factor, c.sesiones, c.disponibles, c.retos], ['bloqueada', null, 0, 0, 0]);
        }
        assert.equal(await ejecutar('--solicitar', destino), false);
    }));

test('PANEL-001 · interrupción y vencimiento. Solo una confirmación en carrera', opciones, () =>
    escenario('reinscripcion', async ({ destino, password, control, solicitar, cuenta }) => {
        assert.ok(await ejecutar('--bloquear', destino));
        const primera = await solicitar();
        await control.query("UPDATE plataforma_retos SET expira_en=now()-interval '1 second' WHERE consumido_en IS NULL");
        assert.equal(await ejecutar('--confirmar', await confirmar(primera, password)), false);
        const datos = await confirmar(await solicitar(), password);
        const resultados = await Promise.all([ejecutar('--confirmar', datos), ejecutar('--confirmar', datos)]);
        assert.equal(resultados.filter(Boolean).length, 1);
        const { rows } = await control.query("SELECT resultado FROM plataforma_eventos WHERE operacion='custodia.confirmar' ORDER BY instante");
        assert.deepEqual(rows.map(r => r.resultado), ['rechazado', 'aceptado', 'rechazado']);
        const c = await cuenta();
        assert.deepEqual([c.estado, c.disponibles, c.sesiones, c.retos], ['activa', 8, 0, 0]);
        assert.ok(await ejecutar('--bloquear', destino));
        assert.equal(await ejecutar('--confirmar', datos), false);
        assert.equal((await cuenta()).estado, 'bloqueada');
    }));

test('PANEL-002 · fallo de escritura de auditoría revierte toda la confirmación', opciones, t =>
    escenario('activa', async ({ destino, password, solicitar, cuenta }) => {
        assert.ok(await ejecutar('--bloquear', destino));
        const datos = await confirmar(await solicitar(), password);
        const consultar = Client.prototype.query;
        const fallo = t.mock.method(Client.prototype, 'query', function (sql, ...resto) {
            if (typeof sql === 'string' && sql.startsWith('INSERT INTO plataforma_eventos')
                && resto[0]?.[1] === 'custodia.confirmar') throw new Error('auditoría simulada');
            return consultar.call(this, sql, ...resto);
        });
        try {
            await assert.rejects(ejecutar('--confirmar', datos), /auditoría simulada/);
        } finally {
            fallo.mock.restore();
        }
        const c = await cuenta();
        assert.deepEqual([c.estado, c.factor, c.sesiones, c.disponibles, c.retos], ['bloqueada', null, 0, 0, 1]);
    }));
