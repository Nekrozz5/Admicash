const { test, expect } = require('@playwright/test');
const { randomUUID } = require('node:crypto');

// Solo el frontal de laboratorio con control desechable e identidad sintética.
const origen = 'https://panel.admicash.test';
test.use({
    baseURL: origen, trace: 'off', screenshot: 'off', video: 'off',
    launchOptions: { args: ['--host-resolver-rules=MAP panel.admicash.test 127.0.0.1'] }
});

const boton = (dentro, name) => dentro.getByRole('button', { name, exact: true });
const negocio = (page, name) => page.getByRole('region', { name, exact: true });
const valor = (tarjeta, termino) => tarjeta.getByText(termino, { exact: true })
    .locator('..').locator('dd').first();

async function confirmar(page, control, efecto, aceptar = true, recurso = 'Cafetería') {
    const espera = page.waitForEvent('dialog');
    const clic = control.click();
    const dialogo = await espera;
    const mensaje = dialogo.message();
    if (aceptar) await dialogo.accept();
    else await dialogo.dismiss();
    await clic;
    expect(mensaje).toContain(recurso);
    expect(mensaje).toMatch(efecto);
}

async function comprobarDemoSimulada(page) {
    const demo = page.getByRole('region', { name: 'Demo independiente' });
    const estado = demo.getByRole('status');
    const comprobar = boton(demo, 'Comprobar demo');
    const encender = boton(demo, 'Encender demo');
    const apagar = boton(demo, 'Apagar demo');
    const confirmarDemo = (control, efecto, aceptar) => confirmar(page, control, efecto, aceptar, 'demo');
    await expect(estado).toHaveText('Apagada');
    await confirmarDemo(encender, /cargos/, false);
    await expect(estado).toHaveText('Apagada');

    // La acción recibe el intento de cambiar de destino en el servidor del
    // laboratorio. Una consulta posterior debe encontrar el servicio intacto.
    let alterada = false;
    async function cambiarDestino(ruta) {
        const peticion = ruta.request();
        if (peticion.headers()['next-action'] && peticion.postData()?.includes('"operacion":"encender"')) {
            const [datos] = JSON.parse(peticion.postData());
            expect(Object.keys(datos).sort()).toEqual(['csrf', 'operacion']);
            alterada = true;
            return ruta.continue({ postData: JSON.stringify([{ ...datos, servicio: 'otro' }]) });
        }
        return ruta.continue();
    }
    await page.route('**/plataforma', cambiarDestino);
    await confirmarDemo(encender, /cargos/);
    await expect(estado).toHaveText('Sin confirmar');
    await page.unroute('**/plataforma', cambiarDestino);
    expect(alterada).toBe(true);
    await comprobar.click();
    await expect(estado).toHaveText('Apagada');

    await confirmarDemo(encender, /cargos/);
    await expect(estado).toHaveText('Iniciando');
    await expect(demo.getByRole('button')).toHaveCount(1);
    await comprobar.click();
    await expect(estado).toHaveText('Disponible');
    await expect(demo).toContainText('La demo sigue encendida');
    await confirmarDemo(boton(page, 'Salir'), /sigue encendida.*cargos/, false);
    await expect(estado).toHaveText('Disponible');

    // La pérdida de la consulta descarta la lectura anterior y sus mandos.
    await page.route('**/plataforma', ruta => ruta.abort(), { times: 1 });
    await comprobar.click();
    await expect(estado).toHaveText('Sin confirmar');
    await expect(demo.getByRole('button')).toHaveCount(1);
    await comprobar.click();
    await expect(estado).toHaveText('Disponible');
    await confirmarDemo(apagar, /visita.*perderán sus datos temporales/, false);
    await expect(estado).toHaveText('Disponible');
    await confirmarDemo(apagar, /visita.*perderán sus datos temporales/);
    await expect(estado).toHaveText('Apagando');
    await expect(demo.getByRole('button')).toHaveCount(1);
    await comprobar.click();
    await expect(estado).toHaveText('Apagada');
    await expect(encender).toBeEnabled();
}

// Solo se altera el argumento de la acción. La petición llega al servidor real
// del laboratorio con la cookie de sesión de la página.
async function exigirRechazo(page, control, efecto, cambios) {
    let interceptada = false;
    async function alterar(ruta) {
        const peticion = ruta.request();
        if (peticion.headers()['next-action'] && peticion.postData()?.includes('"revisionEsperada"')) {
            const [datos] = JSON.parse(peticion.postData());
            interceptada = true;
            return ruta.continue({ postData: JSON.stringify([{ ...datos, ...cambios }]) });
        }
        return ruta.continue();
    }
    await page.route('**/plataforma', alterar);
    await confirmar(page, control, efecto);
    await expect(page.getByRole('alert')).toContainText('Acceso interrumpido');
    expect(interceptada).toBe(true);
    await page.unroute('**/plataforma', alterar);
    await page.reload();
}

async function entrar(page) {
    await page.goto('/plataforma');
    if (await page.getByRole('heading', { name: 'Ingreso privado' }).isVisible()) {
        await page.getByLabel('Usuario').fill(process.env.PANEL_E2E_USUARIO);
        await page.getByLabel('Contraseña').fill(process.env.PANEL_E2E_PASSWORD);
        await boton(page, 'Continuar').click();
        await page.getByLabel('Código del autenticador').fill(process.env.PANEL_E2E_CODIGO);
        await boton(page, 'Ingresar').click();
    }
    await expect(negocio(page, 'Cafetería')).toBeVisible();
    await expect(negocio(page, 'Tres Aromas')).toBeVisible();
}

test('el titular modifica un solo negocio, conserva la fecha y no puede abrir vistas retiradas', async ({ page, browserName }) => {
    test.skip(process.env.PANEL_E2E_LAB !== '1' || browserName !== 'chromium', 'Requiere el laboratorio privado del panel.');
    test.setTimeout(90000);
    await entrar(page);
    const cafe = negocio(page, 'Cafetería');
    const aromas = negocio(page, 'Tres Aromas');
    for (const tarjeta of [cafe, aromas]) {
        await expect(valor(tarjeta, 'Acceso comercial')).toHaveText('Activo');
        await expect(valor(tarjeta, 'Estado técnico')).toHaveText('Activo');
        await expect(valor(tarjeta, 'Sitio web')).toHaveText('Sin comprobar');
    }
    await expect(page.getByText(/no indica si hay cajeros conectados/)).toBeVisible();
    await expect(page.getByRole('navigation').getByRole('link')).toHaveCount(2);
    if (process.env.PANEL_DEMO_SIMULADA === 'true') await comprobarDemoSimulada(page);
    else await expect(page.getByRole('button', { name: /demo/i })).toHaveCount(0);
    const otraFecha = await valor(aromas, 'Vencimiento').innerText();
    const fecha = cafe.getByLabel('Nuevo vencimiento');
    const dia = await fecha.inputValue() === '2090-05-16' ? '17' : '16';
    const fuera = { tenantId: randomUUID() };
    await fecha.fill('2090-05-' + dia);
    await exigirRechazo(page, boton(cafe, 'Fijar fecha'), /05\/2090/, fuera);
    await fecha.fill('2090-05-' + dia);
    await confirmar(page, boton(cafe, 'Fijar fecha'), /05\/2090/, false);
    await expect(valor(cafe, 'Vencimiento')).not.toHaveText(dia + '/05/2090');
    await confirmar(page, boton(cafe, 'Fijar fecha'), /05\/2090/);
    await expect(valor(cafe, 'Vencimiento')).toHaveText(dia + '/05/2090');
    await page.reload();
    await expect(valor(cafe, 'Vencimiento')).toHaveText(dia + '/05/2090');
    await expect(valor(aromas, 'Vencimiento')).toHaveText(otraFecha);

    await exigirRechazo(page, boton(cafe, 'Suspender'), /nuevas aperturas/, fuera);
    await confirmar(page, boton(cafe, 'Suspender'), /nuevas aperturas/);
    await expect(valor(cafe, 'Acceso comercial')).toHaveText('Suspendido');
    await expect(valor(cafe, 'Estado técnico')).toHaveText('Activo');
    await exigirRechazo(page, boton(cafe, 'Renovar un mes'), /un mes/, fuera);
    await confirmar(page, boton(cafe, 'Renovar un mes'), /un mes/);
    await expect(valor(cafe, 'Vencimiento')).toHaveText(dia + '/06/2090');
    await expect(valor(cafe, 'Acceso comercial')).toHaveText('Suspendido');
    await exigirRechazo(page, boton(cafe, 'Reactivar'), /quitará la suspensión/, fuera);
    await confirmar(page, boton(cafe, 'Reactivar'), /quitará la suspensión/);
    await expect(valor(cafe, 'Acceso comercial')).toHaveText('Activo');
    await expect(valor(aromas, 'Vencimiento')).toHaveText(otraFecha);
    await expect(valor(aromas, 'Acceso comercial')).toHaveText('Activo');

    await exigirRechazo(page, boton(cafe, 'Renovar un mes'), /un mes/, { csrf: 'invalido' });
    await expect(valor(cafe, 'Vencimiento')).toHaveText(dia + '/06/2090');
    await page.getByRole('link', { name: 'Seguridad' }).click();
    await expect(boton(page, 'Cerrar todas las sesiones')).toBeVisible();
    await expect(page.getByLabel('Nueva contraseña')).toBeVisible();
    for (const vista of ['auditoria', 'alta', 'soporte', 'ficha', 'planes', 'cupos', 'suscripciones', 'cobros', 'cobros-negocio', 'prueba']) {
        const respuesta = await page.goto('/plataforma?vista=' + vista);
        expect(respuesta.status(), vista).toBe(404);
        await expect(cafe).toHaveCount(0);
    }
    await page.goto('/plataforma');
    await boton(page, 'Salir').click();
    await expect(page.getByRole('heading', { name: 'Ingreso privado' })).toBeVisible();
});
