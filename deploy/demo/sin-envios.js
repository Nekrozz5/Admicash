// Solo se precarga en los procesos Next de los visitantes. No conceder conexiones
// de aplicación fuera del PostgreSQL de esta visita ni enviar mensajes desde la demo.
const net = require('node:net');
const db = new URL(process.env.CONTROL_DATABASE_URL);
if (db.hostname !== '127.0.0.1' || !/^540[123]$/.test(db.port)) throw Error('Destino de demo inválido.');
const conectar = net.Socket.prototype.connect;
function desactivado() {
    throw Error('Las conexiones externas están desactivadas en la demo.');
}
require('nodemailer').createTransport = desactivado;
net.Socket.prototype.connect = function (...args) {
    const opciones = typeof args[0] === 'number' ? { port: args[0], host: args[1] }
        : Array.isArray(args[0]) ? args[0][0] : args[0];
    if (opciones?.host !== db.hostname || String(opciones.port) !== db.port || opciones.path) {
        return desactivado();
    }
    return conectar.apply(this, args);
};
