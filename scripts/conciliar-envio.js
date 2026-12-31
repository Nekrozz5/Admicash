'use strict';

// Ejecutor independiente de mantenimiento. No concede acceso al POS ni escribe en control.
const { createHash } = require('node:crypto');
const { constants } = require('node:fs');
const { lstat, mkdtemp, open, realpath, rename, writeFile } = require('node:fs/promises');
const { isAbsolute, join, resolve } = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { Client } = require('pg');
const { GetObjectCommand, S3Client } = require('@aws-sdk/client-s3');
const { cerrarPoolsPostgres, obtenerSslDesdeEntorno } = require('../database/postgres');
const { configurarResolverSecretsManagerDesdeEntorno } = require('../server/tenancy/aws-secrets-manager');
const { validarSlug } = require('../server/tenancy/tenant-registry');
const { ensayarCopia, validarArgumentos } = require('./restore-postgres');

const huella = datos => createHash('sha256').update(JSON.stringify(datos)).digest('hex');

function exigir(ok) {
    if (!ok) throw new Error('Envío sin conciliar.');
}

async function sincronizar(dir) {
    const archivo = await open(dir, 'r');
    try { await archivo.sync(); } finally { await archivo.close(); }
}

async function leerPendiente(ruta) {
    const descriptor = await open(ruta, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let info, texto;
    try {
        info = await descriptor.stat();
        exigir(info.isFile() && info.nlink === 1 && info.uid === process.getuid() &&
            (info.mode & 0o777) === 0o600 && info.size <= 512);
        texto = await descriptor.readFile('utf8');
    } finally {
        await descriptor.close();
    }
    const datos = JSON.parse(texto);
    exigir(Object.keys(datos).sort().join() === 'checksum,corte,ejecucion' &&
        typeof datos.checksum === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(datos.checksum) &&
        Number.isFinite(Date.parse(datos.corte)) && new Date(datos.corte).toISOString() === datos.corte &&
        Date.parse(datos.corte) <= Date.now());
    return { texto, datos, dev: info.dev, ino: info.ino };
}

async function registro(control, slug) {
    const { rows } = await control.query(`
        SELECT t.tenant_id, t.slug, t.database_name, t.base_oid, t.generacion_acceso,
               t.ultimo_backup_exitoso::text AS ultimo, t.xmin::text AS revision
        FROM public.control_tenants t JOIN pg_catalog.pg_database d
          ON d.oid=t.base_oid AND d.datname=t.database_name
        WHERE t.slug=$1 AND t.estado='activo' AND t.schema_version=30
          AND t.registro_oid='public.control_tenants'::regclass::oid`, [slug]);
    exigir(rows.length === 1 && rows[0].generacion_acceso);
    return rows[0];
}

// La lectura independiente se vincula al contenido previo a la subida. Una
// respuesta autoconsistente del almacenamiento por sí sola no basta.
async function verificarObjeto(bucket, region, copia, datos) {
    const s3 = new S3Client({ region });
    let objeto;
    try {
        objeto = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: copia.key,
            VersionId: copia.versionId, ChecksumMode: 'ENABLED' }));
        const meta = objeto.Metadata;
        exigir(objeto.VersionId === copia.versionId && objeto.ChecksumSHA256 === datos.checksum &&
            objeto.ServerSideEncryption === 'AES256' && meta?.corte === datos.corte &&
            meta.formato === '1' && meta.version === 'v30' && ['62', '63'].includes(meta.tablas) &&
            /^[a-f0-9]{64}$/.test(meta.inventario) && Number.isSafeInteger(objeto.ContentLength) &&
            objeto.ContentLength > 0 && objeto.ContentLength <= 5 * 1024 ** 3);
        const hash = createHash('sha256');
        let bytes = 0;
        for await (const parte of objeto.Body) {
            bytes += parte.length;
            exigir(bytes <= objeto.ContentLength);
            hash.update(parte);
        }
        exigir(bytes === objeto.ContentLength && hash.digest('base64') === datos.checksum);
        return Number(meta.tablas);
    } finally {
        objeto?.Body?.destroy?.();
        s3.destroy();
    }
}

async function conciliar({ slug, ejecucion, versionId, sonda, confirmado }) {
    const { BACKUP_S3_BUCKET: bucket, AWS_REGION: region, BACKUP_STATE_DIR: dir } = process.env;
    exigir(confirmado === true && region === 'us-east-2' && bucket?.trim() && bucket === bucket.trim() &&
        process.env.CONTROL_DATABASE_URL?.trim() && process.env.RESTORE_DATABASE_URL?.trim() &&
        dir && isAbsolute(dir) && resolve(dir) === dir && await realpath(dir) === dir &&
        typeof slug === 'string' && slug === validarSlug(slug) && typeof ejecucion === 'string' &&
        /^\d{8}T\d{9}Z-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(ejecucion));
    const privado = await lstat(dir);
    exigir(privado.isDirectory() && privado.uid === process.getuid() && (privado.mode & 0o777) === 0o700);
    const key = slug + '/caja-backup-' + slug + '-s1-' + ejecucion + '.dump';
    const copia = validarArgumentos([key, versionId, 'v30', '--probe', sonda, '--apply']);
    // Conexión propia porque el restaurador cierra sus grupos al retirar la temporal.
    const control = new Client({ connectionString: process.env.CONTROL_DATABASE_URL,
        ssl: obtenerSslDesdeEntorno(), connectionTimeoutMillis: 5000, query_timeout: 10000 });
    let perdida = false;
    control.on('error', () => { perdida = true; });
    control.on('end', () => { perdida = true; });
    try {
        await control.connect();
        const { rows: [lock] } = await control.query(
            "SELECT pg_try_advisory_lock(hashtextextended('d08:actividad', 0)) AS libre");
        exigir(lock.libre);
        const base = await registro(control, slug);
        const identidad = huella([bucket, region, base.tenant_id, slug, base.database_name, base.base_oid]);
        const ruta = join(dir, '.envio-' + identidad + '.json');
        const previo = await leerPendiente(ruta);
        exigir(previo.datos.ejecucion === ejecucion);
        const tablas = await verificarObjeto(bucket, region, copia, previo.datos);
        const prueba = await ensayarCopia({ ...copia, confirmado: true });
        exigir(prueba.coincide === true && prueba.corte === previo.datos.corte && prueba.tablas === tablas &&
            (tablas !== 63 || prueba.actividad === true));
        // Crear el comprobante antes de mover el pendiente. Nunca sustituir otro expediente.
        const expediente = await mkdtemp(join(dir, '.conciliacion-' + huella([identidad, ejecucion, versionId]) + '-'));
        const recibo = { ejecucion, corte: prueba.corte, checksum: previo.datos.checksum,
            versionId, identidad, control: huella(base), tablas, verificado: new Date().toISOString() };
        await writeFile(join(expediente, 'verificacion.json'), JSON.stringify(recibo),
            { flag: 'wx', mode: 0o600, flush: true });
        await sincronizar(expediente);
        await sincronizar(dir);
        exigir(!perdida && isDeepStrictEqual(await registro(control, slug), base) &&
            isDeepStrictEqual(await leerPendiente(ruta), previo) && !perdida);
        await rename(ruta, join(expediente, 'intencion.json'));
        await sincronizar(expediente);
        await sincronizar(dir);
        return { resultado: 'envio_conciliado', comprobante: huella(recibo), autoriza_operar: false };
    } finally {
        await control.end();
    }
}

if (require.main === module) {
    const [slug, ejecucion, versionId, opcion, sonda, orden] = process.argv.slice(2);
    Promise.resolve().then(() => {
        exigir(process.argv.length === 8 && opcion === '--probe' && orden === '--apply');
        configurarResolverSecretsManagerDesdeEntorno();
        return conciliar({ slug, ejecucion, versionId, sonda, confirmado: true });
    }).finally(cerrarPoolsPostgres).then(r => console.log(JSON.stringify(r))).catch(() => {
        console.error('Conciliación incompleta. Revisar la intención y el comprobante antes de reintentar.');
        process.exitCode = 1;
    });
}

module.exports = { conciliar };
