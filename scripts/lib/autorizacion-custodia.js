'use strict';

const { createPublicKey, verify } = require('node:crypto');
const { fstatSync } = require('node:fs');

const PLAZO_MS = 300_000;
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const TOKEN = /^[a-f0-9]{64}$/;
const USO = 'admicash/reinscripcion-titular/v1';

function campos(objeto, nombres) {
    return objeto !== null && typeof objeto === 'object' && !Array.isArray(objeto)
        && Object.keys(objeto).length === nombres.length && nombres.every(k => Object.hasOwn(objeto, k));
}

function destinoValido({ base, origen, titular }) {
    if (typeof base !== 'string' || !/^[a-zA-Z0-9_-]{1,63}$/.test(base)
        || typeof titular !== 'string' || !UUID.test(titular)
        || typeof origen !== 'string' || !/^https:\/\/panel\.[a-z0-9.-]+$/.test(origen)) return false;
    return origen.length <= 261 && origen.slice('https://panel.'.length).split('.')
        .every(s => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s));
}

function solicitudValida(s, ahora) {
    return campos(s, ['base', 'origen', 'titular', 'bloqueo', 'reto', 'vence'])
        && destinoValido(s) && typeof s.bloqueo === 'string' && UUID.test(s.bloqueo)
        && typeof s.reto === 'string' && TOKEN.test(s.reto)
        && Number.isSafeInteger(s.vence) && ahora < s.vence && s.vence <= ahora + PLAZO_MS;
}

// Orden fijo y propósito exclusivo. Solo el gestor separado firma la nueva inscripción.
function mensaje({ solicitud: s, semilla, reservas }) {
    return Buffer.from(JSON.stringify([USO, s.base, s.origen, s.titular, s.bloqueo,
        s.reto, s.vence, semilla, reservas]));
}

function publica(valor) {
    if (typeof valor !== 'string' || !/^[A-Za-z0-9+/]{59}=$/.test(valor)) throw new Error('Clave no válida.');
    const clave = createPublicKey({ key: Buffer.from(valor, 'base64'), type: 'spki', format: 'der' });
    if (clave.asymmetricKeyType !== 'ed25519'
        || clave.export({ type: 'spki', format: 'der' }).toString('base64') !== valor) {
        throw new Error('Clave no válida.');
    }
    return clave;
}

function verificar(autorizacion, clave, ahora) {
    if (!campos(autorizacion, ['solicitud', 'semilla', 'reservas', 'firma'])) return false;
    const { solicitud, semilla, reservas, firma } = autorizacion;
    if (!solicitudValida(solicitud, ahora) || typeof semilla !== 'string'
        || !/^[A-Z2-7]{32}$/.test(semilla) || !Array.isArray(reservas)
        || reservas.length !== 8 || new Set(reservas).size !== 8
        || !reservas.every(v => typeof v === 'string' && TOKEN.test(v))
        || typeof firma !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(firma)) return false;
    const bytes = Buffer.from(firma, 'base64');
    return bytes.toString('base64') === firma && verify(null, mensaje(autorizacion), clave, bytes);
}

function esCanal(fd) {
    const info = fstatSync(fd);
    return info.isFIFO() || info.isSocket();
}

// Ninguna entrada sensible en argv, terminal o archivo. No imprimir excepciones originales.
async function ejecutarPrivado(ejecutar, salidaPrivada) {
    if (!esCanal(0) || (salidaPrivada && !esCanal(1))) throw new Error('Se requiere una tubería.');
    let texto = '';
    process.stdin.setEncoding('utf8');
    for await (const parte of process.stdin) {
        texto += parte;
        if (Buffer.byteLength(texto) > 8192) throw new Error('Entrada no válida.');
    }
    const respuesta = await ejecutar(JSON.parse(texto));
    if (!respuesta) throw new Error('Operación denegada.');
    process.stdout.write(salidaPrivada ? JSON.stringify(respuesta) + '\n' : 'Operación completada.\n');
}

function fallo() {
    process.stderr.write('No se pudo completar la operación de custodia.\n');
    process.exitCode = 1;
}

module.exports = { PLAZO_MS, campos, destinoValido, solicitudValida, mensaje, publica, verificar, ejecutarPrivado, fallo };
