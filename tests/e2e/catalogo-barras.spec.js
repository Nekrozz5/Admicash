const { test, expect, iniciarAdmin } = require('./helpers/ciclo-comercial');

test.use({ escenario: 'barras', viewport: { width: 360, height: 800 } });

test('Catálogo · identificar las acciones y cancelar la eliminación con teclado', async ({ page }) => {
    await iniciarAdmin(page, 'admin', '/admin/catalogo');
    await page.getByRole('textbox', { name: 'Buscar artículos' }).fill('cafe');
    const editar = page.getByRole('button', { name: 'Editar Cafe E2E', exact: true });
    const eliminar = page.getByRole('button', { name: 'Eliminar Cafe E2E', exact: true });
    const ayuda = page.getByText('Eliminar Cafe E2E', { exact: true });

    await editar.press('Tab');
    await expect(eliminar).toBeFocused();
    await expect(ayuda).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(ayuda).toBeHidden();
    await expect(eliminar).toBeFocused();

    const confirmacion = page.waitForEvent('dialog');
    const activar = eliminar.press('Enter');
    const aviso = await confirmacion;
    await aviso.dismiss();
    await activar;
    expect(aviso.message()).toContain('Cafe E2E');
    await expect(editar).toBeVisible();
});

test('Catálogo · guardar, buscar, corregir una colisión y reabrir tras retirar el código', async ({ page }) => {
    await iniciarAdmin(page, 'admin', '/admin/catalogo');
    const alta = page.getByRole('form', { name: 'Registrar producto' });
    const campo = contenedor => contenedor.getByRole('textbox', { name: 'Código de barras (opcional)' });
    const buscar = page.getByRole('textbox', { name: 'Buscar artículos' });
    const fila = nombre => page.getByRole('row').filter({ has: page.getByText(nombre, { exact: true }) });
    const editar = nombre => fila(nombre).getByRole('button', { name: 'Editar' }).click();
    const modal = page.getByRole('dialog', { name: /Editar Producto/ });
    const guardar = () => modal.getByRole('button', { name: 'Guardar Cambios' }).click();

    const nuevo = page.getByRole('button', { name: 'Nuevo producto', exact: true });
    await expect(alta).toBeHidden();
    await nuevo.click();
    await alta.getByLabel('Nombre del producto').fill('Taza azul');
    await alta.getByLabel(/Precio de venta/).fill('18.50');
    await alta.getByRole('button', { name: /Libre/ }).click();
    await campo(alta).focus();
    await page.keyboard.type('000123');
    await page.keyboard.press('Enter');
    await expect(campo(alta)).toHaveValue('000123');
    await page.keyboard.press('Tab');
    // Simula una consulta lenta después de guardar y vuelve a abrir el formulario.
    const refrescar = Promise.withResolvers();
    await page.route('**/api/caja', async ruta => {
        await refrescar.promise;
        await ruta.continue();
    }, { times: 1 });
    try {
        await alta.getByRole('button', { name: 'Guardar producto' }).click();
        await expect(alta).toBeHidden();
        await nuevo.click();
        await expect(campo(alta)).toHaveValue('');
        await page.keyboard.press('Escape');
        await expect(alta).toBeHidden();
        await expect(nuevo).toBeFocused();
    } finally {
        refrescar.resolve();
    }
    await expect(fila('Taza azul')).toContainText('000123');
    await page.reload();
    await buscar.fill('123');
    await expect(page.getByText(/No se encontraron artículos/)).toBeVisible();
    await buscar.fill('000123');
    await editar('Taza azul');
    await expect(campo(modal)).toHaveValue('000123');
    await expect(modal.getByLabel(/Precio de Venta/)).toHaveValue('18.5');
    await modal.getByRole('button', { name: 'Cancelar' }).click();

    await buscar.fill('cafe');
    await editar('Cafe E2E');
    await campo(modal).fill('000123');
    await guardar();
    await expect(modal.getByRole('alert')).toContainText('ya está asignado');
    await expect(campo(modal)).toHaveValue('000123');
    await campo(modal).press('End');
    await campo(modal).press('Shift+ArrowLeft');
    await campo(modal).press('Shift+ArrowLeft');
    await campo(modal).press('Shift+ArrowLeft');
    await campo(modal).press('Control+c');
    await campo(modal).press('Control+a');
    await campo(modal).press('Control+v');
    await expect(campo(modal)).toHaveValue('123');
    await guardar();
    await expect(fila('Cafe E2E')).toContainText('123');
    await expect(buscar).toHaveValue('cafe');
    const detalles = fila('Cafe E2E').getByRole('button', { name: /detalles de Cafe E2E/ });
    await detalles.click();
    await expect(detalles).toHaveAttribute('aria-expanded', 'true');
    await expect(fila('Cafe E2E').getByText('Costo unitario', { exact: true })).toBeVisible();
    await page.reload();
    await buscar.fill('123');
    await expect(fila('Taza azul')).toHaveCount(0);
    await editar('Cafe E2E');
    await expect(campo(modal)).toHaveValue('123');
    await campo(modal).fill('');
    await guardar();
    await expect(modal).toBeHidden();
    await buscar.fill('123');
    await expect(page.getByText(/No se encontraron artículos/)).toBeVisible();
    await page.reload();
    await buscar.fill('cafe');
    await editar('Cafe E2E');
    await expect(campo(modal)).toHaveValue('');
});
