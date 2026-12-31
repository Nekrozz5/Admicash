'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { mkdtemp, mkdir, readFile, readdir, writeFile, stat, rm } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { Readable } = require('node:stream');
const { crearVigilancia } = require('../../scripts/lib/comprobantes-copias');

const inicio = Date.UTC(2026, 11, 30);
const plan = { negocios: ['cafeteria', 'tresaromas'], cluster: 'local', propietario: '000000000000',
    bucket: 'prueba', imagen: 'sha256:' + '1'.repeat(64),
    definiciones: { programa: 'control:1', operativas: 'backup:18', restaurar0: 'restore:19' } };
const digest = bytes => createHash('sha256').update(bytes).digest();
const utc = t => new Date(t).toISOString();

function simular(ronda, desde) {
    const id = utc(desde).replace(/[-:.]/g, '') + '-' + randomUUID();
    const bases = ['control_plane', ...plan.negocios].map((base, i) => ({
        base, corte: utc(desde + 1000 + i * 100), versionId: randomUUID(),
        key: i ? base + '/caja-backup-' + base + '-s1-' + id + '.dump' : 'control_plane/control-' + id + '.dump',
        sha256: digest(base).toString('hex'), inventario: digest('filas-' + base).toString('hex'),
        tablas: i ? 62 : 16, registros: 3
    }));
    const objetos = bases.map((ref, i) => ({
        VersionId: ref.versionId, ServerSideEncryption: 'AES256', ContentLength: ref.base.length,
        ChecksumSHA256: digest(ref.base).toString('base64'), bytes: Buffer.from(ref.base),
        Metadata: { corte: ref.corte, version: i ? 'v30' : 'control', formato: '1',
            tablas: String(ref.tablas), inventario: ref.inventario }
    }));
    const copias = bases.map(({ key, versionId, corte, base }, i) => ({ key, versionId, corte,
        ...(i ? { tenant: base, ejecucion: id, esquema: 'v30', estado: 'ok' } : { evento: 'control_respaldado' }) }));
    function restaurar(i) {
        const { base, key, versionId, corte, tablas } = bases[i];
        const destino = 'restore_' + base + '_' + randomUUID().replaceAll('-', '');
        const oid = i + 1;
        let ms = desde + 4000 + 3000 * i;
        const ev = (evento, datos) => ({ evento, utc: utc(++ms), ...datos });
        const lectura = fase => ev('lectura_segundo_tenant', { tenant: bases[3 - i].base, estado: 'ok', fase });
        return [
            ev('dump_verificado', { key, versionId }), ...(i ? [lectura('antes')] : []),
            ev('creacion_temporal_inicio', { destino }), ev('pg_restore_inicio'), ...(i ? [lectura('durante')] : []),
            ev('pg_restore_fin', { estado: 'ok' }),
            ...(i ? [ev('lecturas_solapadas', { cantidad: 1 }),
                ev('esquema_v30_verificado', { destino, oid, pagos_validos: true, saldos_validos: true,
                    turnos_validos: true, movimientos_validos: true, fiscal: true }), lectura('despues')] : []),
            ev('temporal_eliminada', { destino, oid }), ...(i ? [lectura('despues_de_eliminar')] : []),
            ev('restauracion_verificada', { corte, destino, oid, esquema: i ? 'v30' : 'control', tablas,
                registros: 3, usuariosMuestreados: 1, migraciones: 30, coincide: true })
        ];
    }
    function tarea(etapa, comienzo, fin, eventos) {
        return { taskArn: randomUUID(), taskDefinitionArn: plan.definiciones[etapa], clusterArn: plan.cluster,
            startedBy: ronda, lastStatus: 'STOPPED', stopCode: 'EssentialContainerExited',
            createdAt: utc(desde + comienzo), stoppedAt: utc(desde + fin), eventos,
            containers: [{ name: 'App', lastStatus: 'STOPPED', exitCode: 0, imageDigest: plan.imagen }] };
    }
    const programa = tarea('programa', 0, 12000, [copias[0], ...restaurar(0)]);
    const operativas = tarea('operativas', 0, 6000, [copias[1], copias[2],
        { total: 2, exitosos: 2, fallidos: 0, ejecucion: id }]);
    const restaurar0 = tarea('restaurar0', 6000, 15000, [...restaurar(1), ...restaurar(2)]);
    return { programa, operativas, restaurar0, objetos, referencia: { ronda, bases } };
}

function laboratorio({ cambiar = () => {}, directorio, omitir = false, observadorActivo = () => true } = {}) {
    let tiempo = 0, lote;
    const fijar = t => { tiempo = t; };
    const s = crearVigilancia({ plan, directorio, observadorActivo, reloj: () => [inicio + tiempo, tiempo],
        async obtenerTareas({ ronda, desde }) {
            if (omitir && tiempo === 90_000) return null;
            lote = simular(ronda, desde);
            tiempo += 15_000;
            await cambiar(lote, fijar);
            return [lote.operativas, lote.restaurar0, lote.programa];
        },
        leerReferencia: () => lote.referencia,
        abrirObjeto({ Key, ExpectedBucketOwner, Bucket, ChecksumMode, VersionId }) {
            assert.equal(ExpectedBucketOwner, plan.propietario);
            assert.equal(Bucket, plan.bucket);
            assert.equal(ChecksumMode, 'ENABLED');
            const indice = lote.referencia.bases.findIndex(x => x.key === Key);
            const o = lote.objetos[indice];
            assert.equal(VersionId, lote.referencia.bases[indice].versionId);
            return { ...o, Body: Readable.from([o.bytes]) };
        }
    });
    return { s, fijar };
}

test('D08 · tres rondas, una omisión explícita, edad del corte más antiguo y latencia de recepción', async () => {
    const { s, fijar } = laboratorio({ omitir: true, cambiar(lote, reloj) {
        reloj(Date.parse(lote.programa.createdAt) - inicio + 88_942);
    } });
    const ids = new Set();
    for (const t of [0, 90_000, 180_000, 270_000]) {
        fijar(t);
        const r = await s.ronda();
        assert.equal(r.aceptada, t !== 90_000);
        if (r.acta) {
            ids.add(r.acta.ronda);
            assert.equal(r.edadMs, 87_942);
            assert.equal(r.acta.autoriza_operar, false);
        } else assert.equal(r.edadMs, 89_000);
    }
    assert.equal(ids.size, 3);
    assert.equal(s.estado().maximoMs, 267_942);
    assert.equal(s.estado().cortes, 3);
    s.cerrar();
    assert.equal(s.estado().vigente, false);
});

test('D08 · rechaza tareas, objetos, esquemas y comprobantes de continuidad ajenos o parciales', async () => {
    const cambios = [
        d => { d.programa.lastStatus = 'RUNNING'; },
        d => { d.operativas.containers[0].exitCode = 1; },
        d => { d.operativas.containers[0].imageDigest = 'otra'; },
        d => { d.programa.startedBy = 'otra'; },
        d => { d.restaurar0.taskArn = d.programa.taskArn; },
        d => { d.restaurar0.taskDefinitionArn = 'otra:1'; },
        d => { d.restaurar0.createdAt = d.operativas.createdAt; },
        d => { d.programa.stoppedAt = utc(inicio + 20_000); },
        d => { d.operativas.eventos[1].tenant = plan.negocios[0]; },
        d => { d.operativas.eventos[2].fallidos = 1; },
        d => { d.restaurar0.eventos[0].versionId = 'ajena'; },
        d => { d.restaurar0.eventos[4].tenant = plan.negocios[0]; },
        d => { d.restaurar0.eventos[6].cantidad = 0; },
        d => { d.restaurar0.eventos[7].pagos_validos = false; },
        d => { d.restaurar0.eventos[9].oid = 222; },
        d => { d.restaurar0.eventos.pop(); },
        d => { d.programa.eventos.at(-1).coincide = false; },
        d => { d.objetos[0].Metadata.version = 'v30'; },
        d => { d.objetos[1].ServerSideEncryption = ''; },
        d => { d.objetos[2].VersionId = 'ajena'; },
        d => { d.objetos[2].Metadata.corte = d.objetos[1].Metadata.corte; },
        d => { d.objetos[0].bytes[0]++; },
        d => { d.referencia.ronda = 'otra'; },
        d => { d.referencia.bases.pop(); },
        d => {
            d.referencia.bases[0].registros = 2;
            d.programa.eventos.at(-1).registros = 2;
        },
        d => {
            d.referencia.bases[2].tablas = 61;
            d.objetos[2].Metadata.tablas = '61';
            d.restaurar0.eventos.at(-1).tablas = 61;
        },
        d => { d.restaurar0.eventos.at(-1).usuariosMuestreados = '1'; },
        d => { d.referencia.bases[0].inventario = 'f'.repeat(64); },
        d => { d.referencia.bases[1].sha256 = 'f'.repeat(64); }
    ];
    for (const cambiar of cambios) {
        const { s } = laboratorio({ cambiar });
        await assert.rejects(s.ronda(), /Comprobante rechazado/, cambiar.toString());
        assert.equal(s.estado().causa, 'fallo');
        assert.equal(s.estado().cortes, 0);
    }
});

test('D08 · una revocación en vuelo o la parada preventiva impiden entregar un acta tardía', async () => {
    for (const causa of ['revocacion', 'parada_preventiva']) {
        let terminar;
        const { s, fijar } = laboratorio({ cambiar: () => new Promise(resolve => { terminar = resolve; }) });
        const pendiente = s.ronda();
        if (causa === 'revocacion') s.invalidar();
        else fijar(1_740_000);
        assert.equal(s.estado().vigente, false);
        terminar();
        const r = await pendiente;
        assert.equal(r.acta, undefined);
        assert.equal(r.aceptada, false);
        assert.equal(r.causa, causa === 'revocacion' ? 'sin_corte' : causa);
    }
});

test('D08 · una marca de parada en vuelo impide publicar incluso si el respaldo terminó', async t => {
    for (const marca of ['CERRAR', 'INCIDENTE', 'REVOCACION']) {
        const raiz = await mkdtemp(join(tmpdir(), 'd08-'));
        t.after(() => rm(raiz, { recursive: true, force: true }));
        const directorio = join(raiz, 'entrada');
        await mkdir(directorio, { mode: 0o700 });
        const { s } = laboratorio({ directorio, cambiar: () => writeFile(join(directorio, marca), '') });
        await assert.rejects(s.ronda(), /parada/);
        assert.equal(s.estado().vigente, false);
        assert.equal(s.estado().cortes, 0);
        assert.deepEqual(await readdir(directorio), [marca]);
    }
});

test('D08 · perder el observador cierra la ventana aunque vuelva a responder', async () => {
    let activo = true;
    const { s } = laboratorio({ observadorActivo: () => activo });
    assert.ok((await s.ronda()).vigente);
    activo = false;
    assert.equal(s.estado().vigente, false);
    activo = true;
    assert.equal((await s.ronda()).vigente, false);
});

test('D08 · las entregas previas y la pérdida de un acta impiden continuar', async t => {
    const raiz = await mkdtemp(join(tmpdir(), 'd08-'));
    t.after(() => rm(raiz, { recursive: true, force: true }));
    const directorio = join(raiz, 'entrada');
    await mkdir(directorio, { mode: 0o700 });
    const ajena = join(directorio, 'ronda-002');
    await mkdir(ajena, { mode: 0o700 });
    let obtenido = false;
    const previo = laboratorio({ directorio, cambiar() { obtenido = true; } });
    await assert.rejects(previo.s.ronda(), /entrega anterior/);
    assert.equal(obtenido, false);
    await rm(ajena, { recursive: true });
    const { s, fijar } = laboratorio({ directorio });
    assert.ok((await s.ronda()).vigente);
    fijar(90_000);
    assert.ok((await s.ronda()).vigente);
    await rm(join(directorio, 'ronda-001'), { recursive: true });
    assert.equal(s.estado().vigente, false);
});

test('D08 · los errores del proveedor se mantienen fuera del informe', async () => {
    const { s } = laboratorio({ cambiar() { throw new Error('detalle privado'); } });
    await assert.rejects(s.ronda(), { message: 'Comprobante rechazado: fallo de proveedor o entrega' });
    assert.equal(s.estado().causa, 'fallo');
});

test('D08 · entrega privada, agregada y sin sobrescritura para el observador', async t => {
    const raiz = await mkdtemp(join(tmpdir(), 'd08-'));
    t.after(() => rm(raiz, { recursive: true, force: true }));
    const directorio = join(raiz, 'entrada');
    await mkdir(directorio, { mode: 0o700 });
    const { s } = laboratorio({ directorio });
    const r = await s.ronda();
    const carpeta = join(directorio, 'ronda-001');
    const archivo = join(carpeta, 'acta.json');
    const cuerpo = await readFile(archivo, 'utf8');
    assert.deepEqual(JSON.parse(cuerpo), r.acta);
    assert.doesNotMatch(cuerpo, /\.dump|versionId|taskArn|restore_cafeteria|usuariosMuestreados/);
    assert.equal((await stat(carpeta)).mode & 0o777, 0o700);
    for (const f of ['acta.json', 'SHA256SUMS']) assert.equal((await stat(join(carpeta, f))).mode & 0o777, 0o600);
    assert.equal(await readFile(join(carpeta, 'SHA256SUMS'), 'utf8'), digest(cuerpo).toString('hex') + '  acta.json\n');
    const otro = laboratorio({ directorio }).s;
    await assert.rejects(otro.ronda(), /entrega anterior/);
    assert.equal(otro.estado().vigente, false);
    assert.equal(await readFile(archivo, 'utf8'), cuerpo);
});

test('D08 · perfiles distintos detienen el ensayo antes de pedir tareas', async t => {
    const { coordinarEnsayo } = require('../../scripts/lib/lectura-copias-aws');
    const { iniciarAdmision } = require('../../scripts/lib/admision-ensayo');
    const directorio = await mkdtemp(join(tmpdir(), 'perfiles-'));
    t.after(() => rm(directorio, { recursive: true, force: true }));
    const guardia = iniciarAdmision(directorio, 5);
    let solicitudes = 0;
    const { s } = laboratorio({ cambiar() { solicitudes++; } });
    const ensayo = coordinarEnsayo({ vigilancia: s, guardia });
    t.after(ensayo.cerrar);
    assert.equal((await guardia.estado()).limiteMs, 300000);
    assert.equal(s.estado().limiteMs, 1800000);
    await assert.rejects(ensayo.ronda(), /suspendido/);
    assert.equal(solicitudes, 0);
});

test('D08 · el lector AWS enlaza tres tareas exactas, registros paginados y tres objetos versionados', async t => {
    const { crearVigilanciaAws, coordinarEnsayo } = require('../../scripts/lib/lectura-copias-aws');
    const { iniciarAdmision } = require('../../scripts/lib/admision-ensayo');
    const { GetBucketVersioningCommand, GetBucketLifecycleConfigurationCommand,
        GetObjectCommand } = require('@aws-sdk/client-s3');
    const prefijo = 'arn:aws:ecs:us-east-2:000000000000:';
    const cluster = prefijo + 'cluster/laboratorio';
    const politica = require('../../deploy/s3-backup-lifecycle.json');
    for (const fallo of [null, 'ajena', 'otra_ronda', 'en_curso', 'parcial', 'otra_region',
        'sin_versiones', 'retencion', 'sin_marcadores', 'marcadores_con_plazo', 'prefijo',
        'regla_adicional', 'regla_inactiva', 'dos_filtros', 'filtro_parcial',
        'retencion_anterior', 'carga_incompleta', 'sin_fin', 'truncado', 'objeto',
        'integrado', 'referencia_ajena', 'inventario_ajeno', 'observador_perdido']) {
        const integrado = ['integrado', 'referencia_ajena', 'inventario_ajeno', 'observador_perdido'].includes(fallo);
        let lote, tareas, tiempo = 0, leidos = 0, paginas = 0;
        const s = crearVigilanciaAws({ plan: { ...plan, cluster }, perfil: 'ensayo',
            observadorActivo: () => true, reloj: integrado ? undefined : () => [inicio + tiempo, tiempo],
            async esperarTareas({ ronda, desde }) {
                lote = simular(ronda, desde);
                if (integrado) {
                    // Comprimir solo las fechas del proveedor sintético. Los dos procesos usan tiempo real.
                    lote = JSON.parse(JSON.stringify(lote), (k, v) => k === 'bytes' ? Buffer.from(v.data) :
                        typeof v === 'string' && /^\d{4}-\d\d-\d\dT.*Z$/.test(v) ?
                            utc(desde + Math.floor((Date.parse(v) - desde) / 1000)) : v);
                    await new Promise(resolve => setTimeout(resolve, 25));
                }
                tiempo += 15000;
                tareas = [lote.restaurar0, lote.operativas, lote.programa].map(t => ({
                    ...t, clusterArn: cluster, taskArn: prefijo + 'task/laboratorio/' + t.taskArn.replaceAll('-', '')
                }));
                return tareas.map(t => t.taskArn);
            },
            leerReferencia: () => lote.referencia,
            async consultar(args) {
                assert.deepEqual(args.slice(-7), ['--region', 'us-east-2', '--profile', 'ensayo',
                    '--no-cli-pager', '--output', 'json']);
                if (args[0] === 'ecs') {
                    assert.deepEqual(args.slice(1, 5), ['describe-tasks', '--cluster', cluster, '--tasks']);
                    assert.deepEqual(args.slice(5, 8), tareas.map(t => t.taskArn));
                    const tasks = tareas.map(({ eventos, ...t }) => ({
                        ...t, stoppedAt: t.stoppedAt.replace('Z', '000+00:00')
                    }));
                    if (fallo === 'ajena') tasks[1].taskArn = tasks[0].taskArn;
                    if (fallo === 'otra_ronda') tasks[1].startedBy = 'anterior';
                    if (fallo === 'en_curso') tasks[0].lastStatus = 'RUNNING';
                    return { tasks, failures: fallo === 'parcial' ? ['MISSING'] : [] };
                }
                assert.deepEqual(args.slice(0, 5), ['logs', 'get-log-events', '--log-group-name',
                    '/ecs/programa-cajas-dev', '--log-stream-name']);
                assert.ok(args.includes('--start-from-head') && args.includes('--no-paginate'));
                const t = tareas.find(t => 'app/App/' + t.taskArn.split('/').at(-1) === args[5]);
                const n = args.includes('--next-token=b') ? 2 : args.includes('--next-token=a') ? 1 : 0;
                const filas = [t.eventos.slice(0, 1), t.eventos.slice(1), []][n];
                return { nextForwardToken: fallo === 'sin_fin' ? String(++paginas) : n === 0 ? 'a' : 'b',
                    events: filas.map(e => ({ message: fallo === 'truncado' ? '{' : JSON.stringify(e) })) };
            },
            s3: {
                config: { region: async () => fallo === 'otra_region' ? 'us-east-1' : 'us-east-2' },
                async send(comando) {
                    assert.equal(comando.input.ExpectedBucketOwner, plan.propietario);
                    assert.equal(comando.input.Bucket, plan.bucket);
                    if (comando instanceof GetBucketVersioningCommand) {
                        return { Status: fallo === 'sin_versiones' ? 'Suspended' : 'Enabled' };
                    }
                    if (comando instanceof GetBucketLifecycleConfigurationCommand) {
                        const copia = structuredClone(politica);
                        // El stack añade la limpieza de marcadores al cargar el JSON base.
                        const principal = copia.Rules[0];
                        const marcas = { ID: 'remove-expired-delete-markers', Status: 'Enabled',
                            Prefix: '', Expiration: { ExpiredObjectDeleteMarker: true } };
                        if (fallo !== 'sin_marcadores') copia.Rules.push(marcas);
                        if (fallo === 'marcadores_con_plazo') marcas.Expiration.Days = 1;
                        if (fallo === 'prefijo') principal.Filter.Prefix = 'otro/';
                        if (fallo === 'dos_filtros') principal.Prefix = '';
                        if (fallo === 'filtro_parcial') principal.Filter = { ObjectSizeGreaterThan: 100 };
                        if (fallo === 'retencion_anterior') principal.NoncurrentVersionExpiration.NoncurrentDays = 1;
                        if (fallo === 'carga_incompleta') principal.AbortIncompleteMultipartUpload.DaysAfterInitiation = 1;
                        if (fallo === 'regla_adicional') copia.Rules.push({ ...marcas, ID: 'extra' });
                        if (fallo === 'regla_inactiva') marcas.Status = 'Disabled';
                        if (fallo === 'retencion') copia.Rules[0].Expiration.Days = 1;
                        if (integrado) {
                            delete marcas.Prefix;
                            marcas.Filter = {};
                            copia.Rules.reverse();
                        }
                        return copia;
                    }
                    assert.ok(comando instanceof GetObjectCommand);
                    const ref = lote.referencia.bases[leidos];
                    assert.equal(comando.input.Key, ref.key);
                    assert.equal(comando.input.VersionId, ref.versionId);
                    const o = lote.objetos[leidos++];
                    if (fallo === 'objeto') o.VersionId = 'ajena';
                    return { ...o, Body: Readable.from([o.bytes]) };
                }
            }
        });
        if (integrado) {
            const dir = await mkdtemp(join(tmpdir(), 'recibir-'));
            t.after(() => rm(dir, { recursive: true, force: true }));
            const guardia = iniciarAdmision(dir);
            const ensayo = coordinarEnsayo({ vigilancia: s, guardia, contrastar({ ronda }) {
                const origen = { pagos: [[], []], acceso: ['a'.repeat(64), 'b'.repeat(64)], inventario: 'c'.repeat(64) };
                const restaurado = structuredClone(origen);
                const comprobantes = lote.referencia.bases.map(o => digest(JSON.stringify([
                    ronda, o.base, o.key, o.versionId, o.sha256, o.inventario
                ])).toString('hex'));
                if (fallo === 'referencia_ajena') comprobantes.reverse();
                if (fallo === 'inventario_ajeno') restaurado.acceso.reverse();
                return { ronda, comprobantes, origen, restaurado };
            } });
            t.after(ensayo.cerrar);
            const orden = { tipo: 'cobro', negocio: 'A', centavos: 2500 };
            let envios = 0;
            const accion = () => {
                envios++;
                return { negocio: 'A', centavos: 2500, clave: 'd'.repeat(64) };
            };
            await assert.rejects(ensayo.ejecutar(orden, accion));
            if (fallo === 'integrado' || fallo === 'observador_perdido') {
                const respuesta = await ensayo.ronda();
                assert.ok(respuesta.recibida && respuesta.edadMs >= 0 && !respuesta.autoriza_operar);
                if (fallo === 'integrado') {
                    await ensayo.ejecutar(orden, accion);
                    assert.equal((await guardia.estado()).cabeza.n, 3);
                    await ensayo.ejecutar({ tipo: 'baja', negocio: 'A', acceso: 'e'.repeat(64) },
                        () => assert.equal(s.estado().causa, 'revocacion'));
                } else guardia.cerrar();
            } else await assert.rejects(ensayo.ronda(), /suspendido/);
            await assert.rejects(ensayo.ejecutar(orden, accion));
            assert.equal(envios, fallo === 'integrado' ? 1 : 0);
            assert.equal(s.estado().vigente, false);
        } else if (!fallo) {
            const r = await s.ronda();
            assert.ok(r.aceptada);
            assert.equal(r.acta.autoriza_operar, false);
            assert.equal(leidos, 3);
        } else {
            await assert.rejects(s.ronda(), /Comprobante rechazado/, fallo);
            assert.equal(s.estado().vigente, false);
            assert.equal(leidos, fallo === 'objeto' ? 1 : 0);
        }
    }
});
