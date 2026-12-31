// La plantilla solo admite sockets locales, un nombre de ensayo y una marca efímera.
const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');

function plantillaOrigen({ escucha, sonda, app, marca }) {
    assert.ok(escucha === '127.0.0.1:443' || /^unix:\/tmp\/entrada-panel-[a-zA-Z0-9]+\/tls\.sock$/.test(escucha));
    for (const valor of [sonda, app]) assert.ok(Number.isInteger(valor) && valor > 1023 && valor <= 65535);
    assert.notEqual(sonda, app);
    assert.ok(typeof marca === 'string' && /^[a-f0-9]{64}$/.test(marca));
    const destino = escucha === '127.0.0.1:443'
        ? '127.0.0.1:8443' : escucha.replace('/tls.sock', '/origen.sock');
    assert.ok(![app, sonda].includes(8443));
    // Simular el borde y el túnel en el laboratorio. El cliente no decide el protocolo reenviado.
    const conector = `
upstream origen_panel { server ${destino}; }
server {
    listen ${escucha} ssl;
    server_name panel.admicash.test;
    ssl_certificate tls.crt;
    ssl_certificate_key tls.key;
    if ($ssl_server_name != $host) { return 403; }
    location / {
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";
        proxy_ssl_server_name on;
        proxy_ssl_name panel.admicash.test;
        proxy_ssl_trusted_certificate ca.crt;
        proxy_ssl_verify on;
        proxy_pass https://origen_panel;
        error_page 502 504 = @fallo_conector;
    }
    location @fallo_conector {
        add_header Cache-Control "private, no-store" always;
        return 502;
    }
}
`;
    return conector + readFileSync('deploy/panel/origen.conf', 'utf8')
        .replace('__ESCUCHA__', destino).replace('__SONDA__', String(sonda))
        .replace('__APP__', String(app)).replace('__MARCA__', marca);
}

module.exports = { plantillaOrigen };
