'use strict';

// Solo en el equipo separado del titular. Sin código del servidor ni conexión a la base.
const { createPrivateKey, randomBytes, sign } = require('node:crypto');
const { generateSecret } = require('otplib');
const { campos, solicitudValida, mensaje, ejecutarPrivado, fallo } = require('./lib/autorizacion-custodia');

function firmar(datos) {
    if (!campos(datos, ['solicitud', 'destino', 'privada'])) return false;
    const { solicitud, destino, privada } = datos;
    if (!solicitudValida(solicitud, Date.now()) || !campos(destino, ['base', 'origen', 'titular', 'bloqueo'])
        || !Object.keys(destino).every(k => destino[k] === solicitud[k])
        || typeof privada !== 'string') return false;
    const clave = createPrivateKey({ key: Buffer.from(privada, 'base64'), type: 'pkcs8', format: 'der' });
    if (clave.asymmetricKeyType !== 'ed25519') return false;
    const alta = {
        solicitud, semilla: generateSecret({ length: 20 }),
        reservas: Array.from({ length: 8 }, () => randomBytes(32).toString('hex'))
    };
    return { ...alta, firma: sign(null, mensaje(alta), clave).toString('base64') };
}

if (require.main === module) {
    if (process.argv.length !== 2) fallo();
    else ejecutarPrivado(firmar, true).catch(fallo);
}

module.exports = { firmar };
