const { randomUUID } = require('node:crypto');
const { test, expect, iniciarAdmin, apiNavegador, vender, productos, estacion } = require('./helpers/ciclo-comercial');
const { consultarEstadoComercial } = require('./helpers/datos-comerciales');
const { ejecutarMigracionesPlataforma } = require('../../database/migraciones-control');

test.use({ viewport: { width: 360, height: 800 }, trace: 'off', screenshot: 'off', video: 'off' });
const boton = (pagina, name) => pagina.getByRole('button', { name, exact: true });

function controlTemporal() {
  const url = process.env.CONTROL_DATABASE_URL;
  if (!/^\/pos_f3_[a-f0-9]{20}_0$/.test(new URL(url).pathname)) throw new Error('Se requiere el control temporal.');
  return url;
}

test.describe('Sesión del cajero', () => {
  test.use({ escenario: 'BZ' });

  test('AUTH-001 · la baja exige un ingreso nuevo en la misma terminal y conserva el turno', async ({
    page, paginaAdmin, consultar, turno,
  }) => {
    test.setTimeout(120_000);
    controlTemporal();
    await ejecutarMigracionesPlataforma({ planes: true });
    const sesion = async () => {
      const { status, datos } = await apiNavegador(page, '/api/auth');
      expect(status).toBe(200);
      return datos.usuarioSesion;
    };
    const credencial = async () => (await page.context().cookies()).find(c => c.name === 'pos_session')?.value;
    const original = await credencial();
    expect(Boolean(original)).toBe(true);
    const cajero = await sesion();
    expect(cajero.rol).toBe('user');

    // Tomar una venta real como modelo y cambiar su clave en cada intento.
    // Chromium conserva la sesión original sin grabar el estado del navegador.
    const [respuesta] = await Promise.all([
      page.waitForResponse(r => r.request().headers()['next-action'] && r.request().postData()?.includes('metodoPago')),
      vender(page, productos.efectivo, 'efectivo'),
    ]);
    const peticion = respuesta.request();
    const [venta] = JSON.parse(peticion.postData());
    const accion = peticion.headers()['next-action'];
    const estado = async () => {
      const { movimientos, pagos, detalle, stock, kardex, turnos } = await consultarEstadoComercial(consultar);
      return { movimientos, pagos, detalle, stock, kardex, turnos };
    };
    const inicial = await estado();
    async function comprobarRechazo() {
      expect(await credencial() === original).toBe(true);
      const usuario = await sesion();
      const rechazado = await page.evaluate(async ({ accion, venta }) => {
        const respuesta = await fetch('/caja/pos', {
          method: 'POST',
          headers: { 'next-action': accion, 'Content-Type': 'text/plain;charset=UTF-8', Accept: 'text/x-component' },
          body: JSON.stringify([venta]),
        });
        return respuesta.ok && (await respuesta.text()).includes('"status":401');
      }, { accion, venta: { ...venta, claveVenta: randomUUID() } });
      expect(usuario).toBeNull();
      expect(rechazado).toBe(true);
      expect(await estado()).toEqual(inicial);
    }

    await iniciarAdmin(paginaAdmin, 'propietario', '/admin/usuarios');
    paginaAdmin.on('dialog', dialogo => dialogo.accept());
    await paginaAdmin.getByRole('listitem').filter({ hasText: 'Cajero E2E' })
      .getByRole('button', { name: 'Dar de baja' }).click();
    const reactivar = boton(paginaAdmin, 'Reactivar a Cajero E2E');
    await expect(reactivar).toBeVisible();
    await comprobarRechazo();
    await reactivar.click();
    await expect(reactivar).toHaveCount(0);
    expect(await consultar('SELECT activo FROM usuarios WHERE id = $1', [cajero.id])).toEqual([{ activo: 1 }]);
    await comprobarRechazo();

    // Salir retira la sesión sin cerrar el turno ni desemparejar la terminal.
    await boton(page, 'Abrir menú de navegación').click();
    page.on('dialog', dialogo => dialogo.accept());
    await boton(page, 'Salir').click();
    await expect(page.getByText('Iniciar Sesión en Caja', { exact: true })).toBeVisible();
    await page.getByLabel('Selecciona tu Usuario').selectOption({ label: 'Cajero E2E' }, { timeout: 5000 });
    await page.getByLabel('PIN / Contraseña').fill(process.env.POS_E2E_PIN);
    await boton(page, 'Ingresar a Caja').click();
    await expect(page.getByText(`Turno #${turno.id} (${estacion})`)).toBeVisible();
    expect(await sesion()).toEqual(cajero);
    expect(await credencial() !== original).toBe(true);
    expect(await consultar("SELECT id FROM cajas WHERE estado = 'abierta'")).toEqual([{ id: turno.id }]);
    expect(await consultar("SELECT id FROM dispositivos_pos WHERE estado = 'activo'")).toEqual([{ id: String(cajero.deviceId) }]);
    expect(await estado()).toEqual(inicial);
  });
});
