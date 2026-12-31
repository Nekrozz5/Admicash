// Ventana de prueba de identidad. Solo admite un control nuevo en disco efímero.
'use strict';
const assert = require('node:assert/strict');
const { randomBytes, X509Certificate, createPrivateKey } = require('node:crypto');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: esperar } = require('node:timers/promises');
const { iniciarSonda } = require('./entrada.cjs');
const { ejecutarMigracionesControl, ejecutarMigracionesPlataforma } = require('../../database/migraciones-control');
const { obtenerPool, cerrarPoolsPostgres } = require('../../database/postgres');
const { prepararAltaPrivada } = require('../../server/repositories/identidad-plataforma.repo');
const { crearTenant, validarSlugAlta } = require('../../server/tenancy/tenant-registry');
const { exigirEntradaNegocio } = require('../../server/tenancy/host-plataforma');

const dir = '/tmp/d-panel';
const host = 'panel.admicash.com';
const origen = 'https://' + host;
const aleatorio = () => randomBytes(32).toString('hex');
const binarios = { PATH: '/usr/local/bin:/usr/sbin:/usr/bin:/bin', LANG: 'C', HOME: dir };
const guardar = (archivo, texto) => writeFileSync(dir + '/' + archivo, texto, { flag: 'wx', mode: 0o600 });
const ejecutar = (programa, args) => execFileSync(programa, args, {
    env: binarios, cwd: dir, stdio: 'ignore', timeout: 30000
});

function validar({ password, invitacion, certificado, clave, acceso }) {
    const ahora = Date.now();
    const fin = acceso?.vence * 1000;
    if (!Number.isSafeInteger(acceso?.vence) || fin <= ahora || fin > ahora + 1800000
        || typeof invitacion !== 'string' || typeof password !== 'string'
        || !/^[a-f0-9]{64}$/.test(invitacion) || !/^[a-f0-9]{64}$/.test(password)
        || password === invitacion) throw Error('Configuración de ensayo inválida');
    const cert = new X509Certificate(certificado);
    if (cert.ca || !cert.checkHost(host, { wildcards: false, subject: 'never' })
        || Date.parse(cert.validFrom) > ahora || Date.parse(cert.validTo) < fin
        || !cert.checkPrivateKey(createPrivateKey(clave))) throw Error('Certificado de ensayo inválido');
    return fin;
}

// Ejecutar antes de crear PostgreSQL y sin ninguna URL de control. Si la
// reserva fallase, el registro no podría abrir un pool ni persistir un alta.
async function comprobarReserva(web) {
    assert.ok(!process.env.CONTROL_DATABASE_URL);
    Object.assign(process.env, { TENANCY_MODE: web.TENANCY_MODE, TENANT_HOST_SUFFIX: web.TENANT_HOST_SUFFIX,
        TRUST_PROXY: web.TRUST_PROXY, PANEL_HABILITADO: 'false' });
    for (const slug of ['panel', ' PANEL ', '\tPaNeL\u00a0', ' DeMo ']) {
        await assert.rejects(crearTenant({ slug, nombre: 'Ensayo', databaseName: 'ensayo' }), /reservado/);
    }
    assert.equal(validarSlugAlta(' panel-2 '), 'panel-2');
    const headers = new Headers({ host, 'x-forwarded-proto': 'https', 'x-forwarded-host': host,
        'x-forwarded-port': '443' });
    for (const ruta of ['/caja/pos', '/admin', '/api/caja']) {
        assert.throws(() => exigirEntradaNegocio({ method: 'GET', url: origen + ruta, headers }),
            error => error.status === 404);
    }
}

function configuracion(marca) {
    const servidor = readFileSync('deploy/panel/origen.conf', 'utf8')
        .replaceAll('panel.admicash.test', host).replace('__ESCUCHA__', '127.0.0.1:8443')
        .replace('__SONDA__', '3100').replace('__APP__', '3001').replace('__MARCA__', marca);
    const rutas = ['client_body', 'proxy', 'fastcgi', 'scgi', 'uwsgi']
        .map(nombre => nombre + '_temp_path ' + dir + '/' + nombre + ';').join('\n');
    return `worker_processes 1;
pid ${dir}/nginx.pid;
error_log /dev/null;
events { worker_connections 128; }
http {
    access_log off;
    server_tokens off;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_tickets off;
    proxy_http_version 1.1;
    proxy_redirect off;
    ${rutas}
    ${servidor}
}`;
}

async function prepararControl(datos, web) {
    // El superusuario solo existe en el clúster recién inicializado. La web
    // recibe otra conexión por socket, sin permisos de migración ni de alta.
    const conexion = (user, password) => 'postgresql://' + user + ':' + password
        + '@localhost/postgres?host=' + dir + '&port=55432';
    const admin = aleatorio();
    guardar('inicio', admin + '\n');
    ejecutar('initdb', ['--no-locale', '-E', 'UTF8', '--auth-local=scram-sha-256',
        '--auth-host=reject', '--pwfile=inicio', '-D', 'db']);
    ejecutar('pg_ctl', ['-D', 'db', '-w', '-t', '15', '-l', '/dev/null', '-o',
        "-c listen_addresses='' -c unix_socket_directories=" + dir
        + ' -c unix_socket_permissions=0700 -p 55432 -c log_min_error_statement=panic', 'start']);
    process.env.CONTROL_DATABASE_URL = conexion('postgres', admin);
    const pool = obtenerPool(process.env.CONTROL_DATABASE_URL, { max: 2 });
    const { rows: [control] } = await pool.query(`SELECT current_database() = 'postgres'
        AND current_setting('data_directory') = $1 AND inet_server_addr() IS NULL
        AND current_setting('listen_addresses') = '' AND to_regclass('control_tenants') IS NULL AS nuevo`,
    [dir + '/db']);
    if (!control.nuevo) throw Error('Control no aislado');
    await ejecutarMigracionesControl();
    await ejecutarMigracionesPlataforma();
    if (!await prepararAltaPrivada({ usuario: 'titular-ensayo', password: datos.password,
        invitacion: datos.invitacion, origen, base: 'postgres' })) throw Error('Alta de prueba denegada');
    // Valor hexadecimal generado aquí. Ningún identificador ni SQL viene del operador.
    const claveWeb = aleatorio();
    await pool.query(`CREATE ROLE panel_web LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${claveWeb}';
        GRANT USAGE ON SCHEMA public TO panel_web;
        GRANT SELECT ON control_tenants, plataforma_migraciones, plataforma_identidad TO panel_web;
        GRANT UPDATE (password_hash, factor, ultimo_paso, estado, permisos) ON plataforma_identidad TO panel_web;
        GRANT SELECT, INSERT, UPDATE ON plataforma_retos, plataforma_reservas, plataforma_sesiones TO panel_web;
        GRANT SELECT, INSERT, UPDATE, DELETE ON plataforma_limites TO panel_web;
        GRANT INSERT ON plataforma_eventos TO panel_web`);
    web.CONTROL_DATABASE_URL = conexion('panel_web', claveWeb);
    const { rows: [rol] } = await obtenerPool(web.CONTROL_DATABASE_URL).query(`
        SELECT current_user = 'panel_web' AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
        AND NOT has_schema_privilege('public', 'CREATE')
        AND NOT has_table_privilege('plataforma_identidad','INSERT,DELETE')
        AND NOT has_table_privilege('plataforma_eventos','UPDATE,DELETE') AS limitado
        FROM pg_roles WHERE rolname = current_user`);
    if (!rol?.limitado) throw Error('Permisos de prueba inválidos');
}

async function iniciar(datos) {
    const fin = validar(datos);
    if (process.getuid() !== 70 || process.cwd() !== '/app' || process.env.NODE_ENV !== 'production'
        || Object.keys(process.env).some(k => /DATABASE_URL|^PG(HOST|PORT|SERVICE|USER|PASSWORD|OPTIONS)|^RDS_|^TENANT_|^POS_|^PANEL_/.test(k))) {
        throw Error('Entorno ajeno a la prueba');
    }
    process.umask(0o077);
    mkdirSync(dir, { mode: 0o700 });
    const web = { ...binarios, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
        TENANCY_MODE: 'AWS_MULTI_TENANT', TENANT_HOST_SUFFIX: 'admicash.com', TRUST_PROXY: 'true',
        PANEL_HABILITADO: 'true', PANEL_ORIGEN: origen, PANEL_PROXY_SECRET: aleatorio(),
        PANEL_SESSION_KEY: aleatorio(), PANEL_TOTP_KEY_V1: aleatorio(), SESSION_SECRET: aleatorio(),
        REPORTE_DIARIO_MODO: 'off', AWS_EC2_METADATA_DISABLED: 'true', PG_SSL: 'false', PORT: '3001' };
    const hijos = [];
    let sonda, salida, reloj, finalizar;
    const finProceso = new Promise(resolve => { finalizar = resolve; });
    async function apagar(estado) {
        clearTimeout(reloj);
        for (const hijo of hijos.reverse()) {
            if (!hijo.pid || hijo.exitCode !== null || hijo.signalCode !== null) continue;
            const termino = once(hijo, 'exit');
            const limite = setTimeout(() => hijo.kill('SIGKILL'), 4000);
            hijo.kill('SIGTERM');
            await termino;
            clearTimeout(limite);
        }
        await sonda?.cerrar();
        await cerrarPoolsPostgres();
        try { ejecutar('pg_ctl', ['-D', 'db', '-m', 'fast', '-w', '-t', '10', 'stop']); }
        catch { estado = 1; }
        finalizar(estado);
    }
    const cerrar = (estado = 0) => salida ??= apagar(estado);
    function lanzar(nombre, args, env) {
        const hijo = spawn(nombre, args, { stdio: 'ignore', env });
        hijos.push(hijo);
        hijo.once('error', () => cerrar(1));
        hijo.once('exit', () => cerrar(1));
        return hijo;
    }
    try {
        await comprobarReserva(web);
        guardar('tls.crt', datos.certificado);
        guardar('tls.key', datos.clave);
        guardar('nginx.conf', configuracion(web.PANEL_PROXY_SECRET));
        const args = ['-p', dir + '/', '-e', 'stderr', '-c', dir + '/nginx.conf'];
        ejecutar('nginx', [...args, '-t']);
        Object.assign(process.env, web);
        try { await prepararControl(datos, web); }
        finally { delete process.env.CONTROL_DATABASE_URL; await cerrarPoolsPostgres(); }
        const app = lanzar(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', '3001'], web);
        await once(app, 'spawn');
        if (salida || Date.now() >= fin) throw Error('Ventana agotada');
        sonda = await iniciarSonda(JSON.stringify(datos.acceso));
        reloj = setTimeout(() => cerrar(), Math.max(0, fin - Date.now()));
        const nginx = lanzar('nginx', [...args, '-g', 'daemon off;'], binarios);
        await once(nginx, 'spawn');
        await esperar(150);
        if (salida) throw Error('Entrada detenida');
        return { cerrar, finProceso };
    } catch (error) {
        await cerrar(1);
        throw error;
    }
}

async function main() {
    const texto = process.env.PANEL_ENSAYO;
    delete process.env.PANEL_ENSAYO;
    const servidor = await iniciar(JSON.parse(texto));
    for (const senal of ['SIGINT', 'SIGTERM']) process.once(senal, () => servidor.cerrar());
    process.exitCode = await servidor.finProceso;
}

if (require.main === module) main().catch(() => {
    console.error('Ensayo de panel detenido sin abrir la entrada.');
    process.exitCode = 1;
});

module.exports = { iniciar };
