'use strict';

// Solo laboratorio. Recibe dos conexiones de la base desechable y un titular ficticio.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { verificar } = require('../../deploy/panel/rol-pos.cjs');

module.exports = async function ensayar(propietario, pos) {
    const { rows: [r] } = await propietario.query(`
        SELECT current_database()='control_plane' AND current_user='operador'
            AND inet_server_addr() = '127.0.0.1'::inet AS local`);
    assert.ok(r.local && process.env.BLOQUE_LOCAL === '1');
    await verificar(pos);
    const { rows } = await pos.query(`SELECT * FROM control_tenants WHERE estado='activo'
        AND registro_oid='control_tenants'::regclass::oid ORDER BY slug`);
    assert.deepEqual(rows.map(t => t.slug), ['cafeteria', 'tresaromas']);
    const t = rows[0].tenant_id;
    const caso = randomUUID(), titular = randomUUID();
    const denegar = (sql, args) => assert.rejects(pos.query(sql, args), { code: '42501' });
    await denegar('SELECT * FROM plataforma_identidad');
    await denegar('SELECT * FROM plataforma_sesiones');
    await denegar('SELECT * FROM plataforma_eventos');
    await denegar("UPDATE control_tenants SET estado='suspendido' WHERE tenant_id=$1", [t]);
    await denegar('CREATE TEMP TABLE indebida(id int)');
    await denegar('SET ROLE admicash_panel_web');
    await pos.query(`INSERT INTO soporte_limites AS l (clave,inicio,cantidad) VALUES ('prueba',now(),1)
        ON CONFLICT (clave) DO UPDATE SET inicio=now(), cantidad=l.cantidad+1 RETURNING cantidad`);
    await pos.query(`INSERT INTO soporte_casos(id,tenant_id,solicitante,asunto)
        VALUES($1,$2,1,'Ensayo') RETURNING id, numero, solicitante`, [caso, t]);
    await pos.query('SELECT * FROM soporte_casos WHERE id=$1 FOR UPDATE', [caso]);
    await pos.query("UPDATE soporte_casos SET estado='cerrado',cerrado_en=now(),actualizado_en=now() WHERE id=$1", [caso]);
    await denegar('UPDATE soporte_casos SET responsable=NULL WHERE id=$1', [caso]);
    await propietario.query(`INSERT INTO plataforma_identidad(id,usuario,password_hash)
        VALUES($1,'ensayo','inactivo')`, [titular]);
    const mensaje = `INSERT INTO soporte_historial(id,tenant_id,caso_id,solicitante,titular,operacion_id,tipo,texto)
        VALUES (gen_random_uuid(),$1,$2,1,$3,gen_random_uuid(),$4,'Prueba')`;
    await pos.query(mensaje, [t, caso, null, 'crear']);
    await propietario.query(mensaje, [t, caso, titular, 'nota']);
    await propietario.query(mensaje, [t, caso, titular, 'responder']);
    await denegar(mensaje, [t, caso, titular, 'responder']);
    const tipos = 'SELECT tipo FROM soporte_historial ORDER BY orden';
    assert.deepEqual((await pos.query(tipos)).rows.map(f => f.tipo), ['crear', 'responder']);
    assert.equal((await propietario.query(tipos)).rowCount, 3);
    const evento = `INSERT INTO plataforma_eventos(id,actor,operacion,destino,resultado,motivo,correlacion)
        VALUES(gen_random_uuid(),$1,$2,$3,'aceptado','ok',gen_random_uuid())`;
    await pos.query(evento, [null, 'soporte.local.crear', t]);
    await denegar(evento, [titular, 'soporte.local.crear', t]);
    await denegar(evento, [null, 'soporte.panel.asignar', t]);
    await propietario.query('GRANT SELECT (usuario) ON plataforma_identidad TO admicash_pos_web');
    await assert.rejects(verificar(pos), /inesperada/);
    await propietario.query('REVOKE SELECT (usuario) ON plataforma_identidad FROM admicash_pos_web');
    await verificar(pos);
};
