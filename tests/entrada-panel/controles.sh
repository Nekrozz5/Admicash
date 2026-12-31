#!/usr/bin/env bash
# Ejecutar desde la raíz de una copia local verificada con la imagen de ensayo ya disponible.
set -euo pipefail
umask 077
source deploy/panel/publicacion.sh
caso=tests/entrada-panel/controles.cjs
[[ -f $caso && ! -L $caso ]]
docker info >/dev/null
esperado=$(grep -Eom1 'arn:aws:iam::[0-9]{12}:user/[a-z-]+' docs/AWS-DEV.md)
[[ -n $esperado && $(aws sts get-caller-identity --profile jairo-admin --region us-east-2 --query Arn --output text) == "$esperado" ]]
[[ $(docker image inspect --format '{{.Id}} {{.Descriptor.digest}} {{.Os}}/{{.Architecture}}' "$IDENTIDAD_ID") == "$IDENTIDAD_ID $IDENTIDAD_ID linux/amd64" ]]
echo "Identidad verificada en Ohio. Prueba sin red sobre $IDENTIDAD_ID"

# Solo el caso y el material TLS efímero viajan por la entrada estándar.
# Al finalizar el proceso desaparecen el contenedor y sus volúmenes temporales.
{
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=panel.admicash.com' \
    -addext 'subjectAltName=DNS:panel.admicash.com' -addext 'basicConstraints=critical,CA:FALSE' \
    -keyout - -out - 2>/dev/null
  cat "$caso"
} | docker run --rm -i --pull=never --network none --init --read-only --cap-drop ALL \
    --security-opt no-new-privileges --log-driver none --no-healthcheck \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,mode=1777,size=384m \
    --tmpfs /var/lib/postgresql/data:rw,noexec,nosuid,nodev \
    -e NODE_PATH=/app/node_modules --entrypoint /bin/sh "$IDENTIDAD_ID" -ec '
      umask 077
      cd /app
      cat > /tmp/entrada
      sed -n "1,/END CERTIFICATE/p" /tmp/entrada > /tmp/material
      mkdir -p /tmp/tests/entrada-panel
      sed "1,/END CERTIFICATE/d" /tmp/entrada > /tmp/tests/entrada-panel/controles.cjs
      test -s /tmp/tests/entrada-panel/controles.cjs
      exec node --test --test-concurrency=1 /tmp/tests/entrada-panel/controles.cjs'
