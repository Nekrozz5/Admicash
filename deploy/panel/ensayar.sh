# Se carga desde aws-dev.sh después de verificar identidad e imágenes.
ensayar_entrada_panel() (
  set -euo pipefail
  umask 077
  local dir imagen
  local opciones=(--rm --network none --pull never --platform linux/amd64 --read-only
    --cap-drop ALL --security-opt no-new-privileges --user 1000:1000)
  [[ ${ID_WEB_ENSAYADA:-} =~ ^sha256:[a-f0-9]{64}$ ]] || die 'Falta la web de referencia.'
  for fuente in deploy/panel/{Dockerfile,entrada.cjs} tests/entrada-panel/sonda.test.cjs; do
    [[ -f $fuente && ! -L $fuente ]] || die 'Material de la sonda ausente o simbólico.'
  done
  dir=$(mktemp -d)
  trap 'rm -f -- "$dir/runtime.tar"; rmdir -- "$dir"' EXIT
  # Conservar los enlaces de musl y libstdc++. No incluir la web, la base ni sus clientes.
  docker run "${opciones[@]}" --workdir / --entrypoint /bin/busybox "$ID_WEB_ENSAYADA" \
    tar -cf - usr/local/bin/node lib/ld-musl-x86_64.so.1 lib/libc.musl-x86_64.so.1 \
    usr/lib/libgcc_s.so.1 usr/lib/libstdc++.so.6 usr/lib/libstdc++.so.6.0.34 \
    etc/ssl/certs/ca-certificates.crt app/node_modules/jose > "$dir/runtime.tar"
  imagen=$(tar -cf - -C deploy/panel Dockerfile entrada.cjs -C "$dir" runtime.tar |
    docker build --network none --pull=false --provenance=false --platform linux/amd64 --quiet -)
  [[ $imagen =~ ^sha256:[a-f0-9]{64}$ ]] || die 'No se pudo identificar la imagen de ensayo.'
  docker run "${opciones[@]}" --entrypoint /usr/local/bin/node "$imagen" -e '
    const fs = require("node:fs");
    const assert = require("node:assert/strict");
    assert.equal(process.getuid(), 1000);
    assert.deepEqual(fs.readdirSync("/app").sort(), ["deploy", "node_modules"]);
    assert.deepEqual(fs.readdirSync("/app/node_modules"), ["jose"]);
    assert.deepEqual(fs.readdirSync("/app/deploy/panel"), ["entrada.cjs"]);
    assert.equal(process.env.PANEL_SONDA_CONFIG, undefined);
    assert.ok(fs.statSync("/etc/ssl/certs/ca-certificates.crt").size > 0);
    console.log("Node", process.version, "jose", require("jose/package.json").version);
  '
  docker run "${opciones[@]}" -i --entrypoint /usr/local/bin/node "$imagen" - \
    < tests/entrada-panel/sonda.test.cjs
  printf 'Sonda verificada solo en local · %s\n' "$imagen"
)
