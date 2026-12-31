// Inicializa únicamente el PostgreSQL de prueba privado del contenedor.
const { Client } = require('pg');
const { ejecutarMigracionesControl, ejecutarMigracionesPlataforma } = require('../database/migraciones-control');
const { sembrarDemo } = require('../scripts/seed_demo');
const { cerrarPoolsPostgres } = require('../database/postgres');

async function preparar() {
    const administrador = new Client({ host: '/tmp', port: 5400, user: 'postgres', database: 'postgres' });
    const clave = process.env.DEMO_DB_PASSWORD;
    if (!/^[a-f0-9]{64}$/.test(clave)) throw Error('Falta la clave temporal');
    await administrador.connect();
    try {
        await administrador.query(`CREATE ROLE ejemplo LOGIN CREATEDB PASSWORD '${clave}'`);
        await administrador.query('CREATE DATABASE control_demo OWNER ejemplo');
        process.env.CONTROL_DATABASE_URL = `postgresql://ejemplo:${clave}@127.0.0.1:5400/control_demo`;
        await ejecutarMigracionesControl();
        await ejecutarMigracionesPlataforma({ soporte: true });
        await sembrarDemo();
        await administrador.query('ALTER ROLE ejemplo NOCREATEDB');
    } finally {
        await cerrarPoolsPostgres();
        await administrador.end();
    }
}

preparar().catch(error => {
    console.error('No se pudo preparar la demostración.', error.code, error.message);
    process.exitCode = 1;
});
