const assert = require('node:assert/strict');
const http = require('node:http');
const { chromium } = require('@playwright/test');

const socketPath = process.argv[2];
const separada = process.argv[3] === 'separada';
const compartida = separada || socketPath === 'https://demo.admicash.com' || process.argv[3] === 'compartida';
const enlace = socketPath === 'https://demo.admicash.com' ? socketPath : /^https:\/\/d[a-z0-9]+\.cloudfront\.net\/?$/.test(socketPath) ?
    new URL(socketPath).origin : 'http://127.0.0.1:4173';
async function verificar() {
    const local = http.createServer((req, res) => {
        if (compartida) {
            req.headers.host = 'demo.admicash.com';
            if (req.headers.origin === enlace) req.headers.origin = 'https://demo.admicash.com';
        }
        const solicitud = http.request({ socketPath, agent: false, headers: { ...req.headers, connection: 'close' }, path: req.url, method: req.method }, salida => {
            res.writeHead(salida.statusCode, salida.headers);
            salida.pipe(res);
        });
        solicitud.on('error', () => { console.error('Demo no disponible.'); res.writeHead(502).end(); });
        req.pipe(solicitud);
    });
    if (enlace.startsWith('http:')) await new Promise(resolve => local.listen(4173, '127.0.0.1', resolve));
    const navegador = await chromium.launch();
    try {
        const abrir = async () => {
            const pagina = await navegador.newPage();
            pagina.setDefaultTimeout(30000);
            pagina.on('pageerror', e => console.log(e.message.slice(0, 140)));
            pagina.on('response', r => { if (r.status() >= 400) console.log(r.status(), new URL(r.url()).pathname); });
            const respuesta = await pagina.goto(enlace, { timeout: 80000 });
            assert.equal(respuesta.status(), 200);
            await pagina.getByText('Café Gourmet & Bakery Aroma', { exact: true }).first().waitFor();
            await pagina.getByRole('link', {name: /Ir a Caja/}).click();
            await pagina.getByText('Americano Clásico 12oz', { exact: true }).first().waitFor();
            return pagina;
        };
        const caja = async pagina => pagina.evaluate(async () => {
            const datos = await (await fetch('/api/caja')).json();
            return [datos.usuarioSesion.rol, datos.movimientos.length];
        });
        const a = await abrir();
        const inicio = await caja(a);
        assert.equal(inicio[0], 'propietario');
        console.log('Se abrió la caja de propietario con', inicio[1], 'movimientos');
        await a.getByText('Americano Clásico 12oz', { exact: true }).first().click();
        const cobrar = a.getByRole('button', {name:/Proceder al Cobro/});
        await cobrar.click();
        await a.getByRole('button', {name:/Confirmar Cobro \(EFECTIVO\)/}).click();
        await a.getByText(/Venta #\d+ registrada exitosamente/).waitFor();
        assert.deepEqual(await caja(a), ['propietario', inicio[1] + 1]);
        const visitas = [a];
        if (separada) {
            const otra = await navegador.newPage();
            const ocupada = await otra.goto(enlace);
            assert.equal(ocupada.status(), 503);
            assert.match(await otra.locator('body').innerText(), /en uso/);
            await otra.close();
        } else {
            const b = await abrir();
            assert.deepEqual(await caja(b), inicio);
            visitas.push(b);
        }
        await a.goto(enlace + '/admin/arqueos');
        await a.getByText((inicio[1] + 1) + ' movimientos auditados', {exact: true}).first().waitFor();
        await a.goto(enlace + '/admin/resumen');
        await a.getByText(/Ventas netas:/).first().waitFor();
        await a.reload();
        await a.getByText(/Ventas netas:/).first().waitFor();
        assert.deepEqual(await caja(a), ['propietario', inicio[1] + 1]);
        if (compartida && !separada) {
            const c = await abrir();
            assert.deepEqual(await caja(c), inicio);
            visitas.push(c);
        }
        const salir = async pagina => {
            await pagina.goto('about:blank');
            const salida = await pagina.request.post(enlace + '/api/auth', {
                data: { accion: 'logout' }, headers: { Origin: enlace }
            });
            assert.equal(salida.status(), 200);
            assert.equal((await pagina.request.get(enlace + '/api/caja')).status(), 401);
        };
        for (const pagina of visitas) await salir(pagina);
        if (separada) {
            // El cierre de PostgreSQL y la eliminación de la copia son asíncronos.
            await new Promise(resolve => setTimeout(resolve, 6000));
            const nueva = await abrir();
            assert.deepEqual(await caja(nueva), inicio);
            await salir(nueva);
        }
        console.log('Verificados venta, aislamiento, administración, recarga y cierre.');
    } catch (error) {
        for (const contexto of navegador.contexts()) for (const pagina of contexto.pages()) {
            console.log((await pagina.locator('body').innerText().catch(() => '')).slice(-640));
        }
        throw error;
    } finally {
        await navegador.close();
        local.close();
        local.closeAllConnections();
    }
}
verificar().catch(error => { console.error(error.message); process.exit(1); });
