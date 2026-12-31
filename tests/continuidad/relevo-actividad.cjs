'use strict';

// Solo lo ejecuta relevo-actividad.sh con un PostgreSQL desechable sin red.
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { existsSync, readFileSync, readdirSync, statSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { setTimeout: esperar } = require('node:timers/promises');
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');
const { conBasesPostgres, urlPruebas } = require('../postgres-fixture');
const { negocioDeSedes } = require('../fixtures/migrations');
const { ejecutarMigracionesControl } = require('../../database/migraciones-control');
const { obtenerPool, cerrarPoolsPostgres } = require('../../database/postgres');
const { instalarSenalEnPrueba } = require('../../scripts/lib/senal-respaldo');
const { iniciarRespaldosAutomaticos } = require('../../scripts/backup-postgres');

const [fase, prefijo] = process.argv.slice(2);
const a = 'cafeteria', b = 'tresaromas';
const estado = '/app/estado-d08';
const trabajo = '/tmp/trabajo';
const mantenimiento = 'postgresql:///postgres?host=/var/run/postgresql&port=5432&user=postgres&sslmode=disable';
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.POSTGRES_TEST_URL, mantenimiento);
assert.equal(process.cwd(), '/app');
process.env = { PATH: process.env.PATH, NODE_ENV: 'test', POSTGRES_TEST_URL: mantenimiento,
    PG_POOL_MAX: '1', BACKUP_DIR: trabajo, BACKUP_STATE_DIR: estado, BACKUP_S3_BUCKET: 'prueba-local',
    AWS_REGION: 'us-east-2', AWS_EC2_METADATA_DISABLED: 'true' };

async function preparar() {
    await conBasesPostgres(['control', a, b], async (pools, bases) => {
        process.env.CONTROL_DATABASE_URL = bases.control.url;
        process.env.TENANT_DATABASE_URLS_JSON = JSON.stringify({ [a]: bases[a].url, [b]: bases[b].url });
        await ejecutarMigracionesControl();
        for (const slug of [a, b]) {
            const { tenantId } = await negocioDeSedes(pools, bases, slug, { otro: slug === b });
            await instalarSenalEnPrueba(pools[slug], tenantId);
        }
        const id = bases.control.base.slice(0, -2);
        assert.equal(bases[a].base, id + '_1');
        assert.equal(bases[b].base, id + '_2');
        writeFileSync('/tmp/preparado', id, { mode: 0o600, flag: 'wx' });
        for (let i = 0; i < 1800; i++) {
            if (existsSync('/tmp/fin')) return;
            await esperar(100);
        }
        throw new Error('Tiempo de ensayo agotado.');
    });
}

function conexion(indice) {
    assert.match(prefijo, /^pos_f3_[a-f0-9]{20}$/);
    const url = urlPruebas();
    url.pathname = '/' + prefijo + '_' + indice;
    // Forzar la ruta de pgpass con un valor desechable sin autoridad en el servidor.
    url.searchParams.set('password', randomUUID());
    return url.toString();
}

function comprobarEstado(pendientes) {
    const archivos = readdirSync(estado);
    const envios = archivos.filter(nombre => /^\.envio-[a-f0-9]{64}\.json$/.test(nombre));
    assert.equal(envios.length, pendientes);
    assert.equal(archivos.filter(nombre => /^\.actividad-[a-f0-9]{64}\.json$/.test(nombre)).length, 2);
    assert.equal(archivos.length, 2 + pendientes);
    for (const nombre of archivos) assert.equal(statSync(join(estado, nombre)).mode & 0o777, 0o600);
    return pendientes ? readFileSync(join(estado, envios[0]), 'utf8') : null;
}

async function comprobar() {
    if (fase === 'sin-montaje') {
        assert.equal(existsSync(estado), false);
        await assert.rejects(iniciarRespaldosAutomaticos(), { code: 'ENOENT' });
        assert.equal(existsSync(estado), false);
        console.log('Sin montaje, el vigilante rechazó el arranque.');
        return;
    }
    assert.ok(['inicial', 'sin-cambios', 'corte', 'relevo', 'segundo-relevo'].includes(fase));
    assert.equal(existsSync(trabajo), false);
    const bases = { [a]: conexion(1), [b]: conexion(2) };
    process.env.CONTROL_DATABASE_URL = conexion(0);
    process.env.TENANT_DATABASE_URLS_JSON = JSON.stringify(bases);
    const bloqueado = fase === 'relevo' || fase === 'segundo-relevo';
    const intencion = bloqueado ? comprobarEstado(1) : null;
    if (fase === 'corte' || fase === 'relevo') {
        const db = obtenerPool(bases[fase === 'corte' ? a : b]);
        const cambio = await db.query('UPDATE productos SET precio=precio+1 WHERE id=1');
        assert.equal(cambio.rowCount, 1);
    }
    const resultados = [], subidas = [];
    const original = console.log;
    console.log = linea => {
        const { tenant, estado } = JSON.parse(linea);
        resultados.push([tenant, estado]);
    };
    S3Client.prototype.send = async comando => {
        assert.ok(comando instanceof PutObjectCommand);
        const { Key, Body, ChecksumSHA256, Bucket } = comando.input;
        assert.equal(Bucket, 'prueba-local');
        const hash = createHash('sha256');
        for await (const bloque of Body) hash.update(bloque);
        assert.equal(hash.digest('base64'), ChecksumSHA256);
        subidas.push(Key.split('/')[0]);
        if (fase === 'corte') {
            assert.deepEqual(subidas, [a]);
            const intento = JSON.parse(comprobarEstado(1));
            assert.equal(intento.checksum, ChecksumSHA256);
            assert.ok(Key.includes(intento.ejecucion));
            const temporales = readdirSync(trabajo).filter(n => n.startsWith('.pg-dump-'));
            assert.ok(temporales.some(n => existsSync(join(trabajo, n, 'pgpass')) &&
                readdirSync(join(trabajo, n)).some(f => f.endsWith('.dump'))));
            // Salida deliberada del contenedor de prueba sin ejecutar la limpieza de la aplicación.
            process.exit(86);
        }
        return { VersionId: randomUUID(), ChecksumSHA256 };
    };
    const vigilancia = await iniciarRespaldosAutomaticos({
        aviso: (motivo, slug) => resultados.push([slug, motivo])
    });
    try {
        for (let i = 0; i < 500 && resultados.length < 2; i++) await esperar(20);
    } finally {
        await vigilancia.cerrar();
        console.log = original;
    }
    assert.notEqual(fase, 'corte');
    const inicial = fase === 'inicial';
    const vecino = inicial || fase === 'relevo';
    assert.deepEqual(resultados.sort(), [
        [a, bloqueado ? 'conciliar_subida' : inicial ? 'ok' : 'sin_cambios'],
        [b, vecino ? 'ok' : 'sin_cambios']
    ]);
    assert.deepEqual(subidas.sort(), inicial ? [a, b] : vecino ? [b] : []);
    assert.equal(comprobarEstado(bloqueado ? 1 : 0), intencion);
    assert.deepEqual(readdirSync(trabajo), []);
    console.log(JSON.stringify({ fase, subidas: subidas.length, bloqueados: Number(bloqueado) }));
}

(fase === 'preparar' ? preparar() : comprobar()).finally(cerrarPoolsPostgres).catch(error => {
    console.error('Falló el relevo de prueba', fase, error.name, error.code || '',
        error.stack?.split('\n').find(linea => linea.includes('relevo-actividad.cjs:'))?.trim());
    process.exitCode = 1;
});
