# Solo laboratorio. Cargar tras comprobar identidad, región y candidata web.
ensayar_paquete_panel() (
  set -euo pipefail
  umask 077
  local fuente archivo imagen
  local -a fuentes=(deploy/panel/{Dockerfile.ensayo,temporal.cjs,origen.conf,entrada.cjs})
  local prueba=tests/entrada-panel/paquete.cjs
  for archivo in "${fuentes[@]}" "$prueba"; do
    [[ -f $archivo && ! -L $archivo ]] || die 'Falta material del paquete temporal.'
  done
  verificar_bases() {
    verificar_candidata
    [[ $ID_WEB_ENSAYADA == sha256:e032a6a56ddb0ea9ed2cc07396f11996b647c54833af7b71421a4e3a1fd6c2d5 &&
       $(docker image inspect --format '{{.Descriptor.digest}}' nginx:stable-alpine) == sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce &&
       $(docker image inspect --format '{{.Descriptor.digest}}' postgres:16.13-alpine) == sha256:4e6e670bb069649261c9c18031f0aded7bb249a5b6664ddec29c013a89310d50 ]] ||
      die 'Las imágenes locales no corresponden a este ensayo.'
  }
  huella_material() { sha256sum -- "${fuentes[@]}" "$prueba" deploy/panel/paquete.sh | sha256sum | cut -d' ' -f1; }
  verificar_bases
  fuente=$(huella_material)
  imagen=$(tar -cf - -- "${fuentes[@]}" | docker build --pull=false --network none --provenance=false \
    --platform linux/amd64 --quiet -f deploy/panel/Dockerfile.ensayo -)
  [[ $imagen =~ ^sha256:[a-f0-9]{64}$ && $(docker image inspect --format '{{.Descriptor.digest}}' "$imagen") == "$imagen" ]] ||
    die 'No se identificó el paquete temporal.'
  verificar_bases
  # La clave efímera solo cruza la tubería a un tmpfs. No se incluye en la imagen.
  {
    openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=panel.admicash.com' \
      -addext 'subjectAltName=DNS:panel.admicash.com' -addext 'basicConstraints=critical,CA:FALSE' \
      -keyout - -out - 2>/dev/null
    cat "$prueba"
  } | docker run --rm -i --pull=never --network none --init --read-only --cap-drop ALL \
    --security-opt no-new-privileges --log-driver none --no-healthcheck \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,mode=1777,size=384m --tmpfs /var/lib/postgresql/data:rw,noexec,nosuid,nodev \
    -e NODE_PATH=/app/node_modules --entrypoint /bin/sh "$imagen" -ec '
      umask 077
      cat > /tmp/entrada
      sed -n "1,/END CERTIFICATE/p" /tmp/entrada > /tmp/material
      sed "1,/END CERTIFICATE/d" /tmp/entrada > /tmp/paquete.cjs
      test -s /tmp/paquete.cjs
      exec node --test --test-concurrency=1 /tmp/paquete.cjs'
  [[ $(huella_material) == "$fuente" ]] || die 'El material cambió durante el ensayo.'
  echo "Paquete solo local · $imagen"
  echo "Fuentes del ensayo · $fuente"
)
