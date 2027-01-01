const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const test = require('node:test');

const carpeta = 'biblioteca-imagenes/correccion';
const vistas = ['app/layout.js', 'app/admin/layout.js', 'components/Acceso.jsx'];
const imagenes = [
    `${carpeta}/admicash-3-logotipo-528.webp`,
    `${carpeta}/admicash-5-icono-192.png`,
    `${carpeta}/admicash-7-simbolo-120.webp`
];
const candidata = 'source deploy/lib/candidata.sh && fuentes_web';
const huella = 'source deploy/lib/candidata.sh && huella_candidata';
const paquetes = [
    [candidata, 'Dockerfile'],
    ['bash deploy/lib/fuentes-web.sh ventana', 'deploy/panel/entrada.cjs'],
    ['bash deploy/lib/fuentes-web.sh continuidad', 'tests/continuidad/interno.sh']
];
const extras = paquetes.map(([, archivo]) => archivo);

// Cada caso usa su propio repositorio temporal y copias de los recursos.
function preparar(t, { registrar = true } = {}) {
    const cwd = fs.mkdtempSync(join(tmpdir(), 'fuentes-web-'));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const opciones = { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: cwd } };
    const ruta = archivo => join(cwd, archivo);
    const ejecutar = comando => spawnSync('bash', ['-euo', 'pipefail', '-c', comando], opciones);
    function salida(comando) {
        const resultado = ejecutar(comando);
        assert.equal(resultado.status, 0, resultado.stderr);
        return resultado.stdout;
    }
    fs.cpSync('deploy/lib', ruta('deploy/lib'), { recursive: true });
    for (const archivo of [...imagenes, ...vistas, ...extras, 'deploy/demo/Dockerfile.entrada', 'deploy/demo/entrada.conf']) {
        fs.mkdirSync(dirname(ruta(archivo)), { recursive: true });
        fs.copyFileSync(archivo, ruta(archivo));
    }
    fs.writeFileSync(ruta('biblioteca-imagenes/original.png'), 'privado');
    fs.writeFileSync(ruta(`${carpeta}/borrador.webp`), 'borrador');
    fs.writeFileSync(ruta(`${carpeta}/.gitkeep`), '');
    salida('git init -q');
    if (registrar) salida('git add -- ' + imagenes.join(' '));
    return { ejecutar, salida, ruta };
}

test('los tres paquetes web llevan solo las imágenes de marca necesarias y conservan su aislamiento', t => {
    const { salida } = preparar(t);
    const importadas = vistas.flatMap(vista => fs.readFileSync(vista, 'utf8').match(/biblioteca-imagenes\/correccion\/[\w.-]+/g) ?? []);
    assert.deepEqual(importadas.sort(), imagenes);
    for (const [comando, extra] of paquetes) {
        const lista = salida(`{ ${comando}; } | tar -cf - --null --files-from=- | tar -tf -`).trim().split('\n');
        assert.deepEqual(lista.filter(p => p.startsWith('biblioteca-imagenes/')).sort(), imagenes);
        assert.deepEqual(lista.filter(p => extras.includes(p)), [extra]);
        for (const archivo of vistas) assert.ok(lista.includes(archivo), archivo);
    }
});

test('una copia sin seguimiento falla en cada paquete web y el panel sin navegador sigue aislado', t => {
    const { ejecutar, salida } = preparar(t, { registrar: false });
    for (const [comando] of paquetes) {
        const resultado = ejecutar(comando);
        assert.notEqual(resultado.status, 0);
        assert.equal(resultado.stdout, '');
    }
    assert.equal(salida('bash deploy/lib/fuentes-web.sh persistente'), 'deploy/panel/entrada.cjs\0');
});

test('el contenido de cada imagen cambia la huella de la candidata', t => {
    const { salida, ruta } = preparar(t);
    let anterior = salida(huella);
    for (const imagen of imagenes) {
        fs.appendFileSync(ruta(imagen), 'cambio');
        const actual = salida(huella);
        assert.notEqual(actual, anterior, imagen);
        anterior = actual;
    }
});

test('la candidata rechaza imágenes no autorizadas, ausentes, vacías o simbólicas', t => {
    const { ejecutar, ruta } = preparar(t);
    const otra = ruta('app/otra.png');
    fs.writeFileSync(otra, 'otra');
    assert.notEqual(ejecutar(candidata).status, 0);
    fs.unlinkSync(otra);
    const logo = ruta(imagenes[0]);
    fs.unlinkSync(logo);
    assert.notEqual(ejecutar(huella).status, 0);
    fs.writeFileSync(logo, '');
    assert.notEqual(ejecutar(huella).status, 0);
    fs.unlinkSync(logo);
    fs.symlinkSync(ruta(imagenes[1]), logo);
    assert.notEqual(ejecutar(huella).status, 0);
});
