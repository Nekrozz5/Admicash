#!/usr/bin/env bash
# Llamado desde aws-dev.sh tras verificar la identidad. Sin etiqueta ni publicación.
set -euo pipefail
umask 077
archivos=(deploy/panel/{Dockerfile.ventana,entrada.cjs,origen.conf,persistente.cjs,ventana.cjs} scripts/rol-panel.js)
verificar_bases() {
    [[ $(docker image inspect --format '{{.Descriptor.digest}}' programa-cajas:v3.14.0) == sha256:e032a6a56ddb0ea9ed2cc07396f11996b647c54833af7b71421a4e3a1fd6c2d5 ]]
    [[ $(docker image inspect --format '{{.Descriptor.digest}}' nginx:stable-alpine) == sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce ]]
}
huella() {
    sha256sum -- "${archivos[@]}" deploy/panel/imagen-ventana.sh | sha256sum | cut -d' ' -f1
}
for f in "${archivos[@]}"; do [[ -f $f && ! -L $f ]]; done
verificar_bases
antes=$(huella)
imagen=$(tar -cf - -- "${archivos[@]}" | docker build --pull=false --network none --provenance=false \
    --platform linux/amd64 --quiet -f deploy/panel/Dockerfile.ventana -)
verificar_bases
[[ $antes == "$(huella)" && $imagen =~ ^sha256:[a-f0-9]{64}$ ]]
[[ $(docker image inspect --format '{{.Descriptor.digest}}' "$imagen") == "$imagen" ]]
estado=0
salida=$(docker run --rm --pull=never --network none --read-only --cap-drop ALL --log-driver=none \
    --security-opt no-new-privileges --tmpfs /tmp:rw,noexec,nosuid,nodev,mode=1777 "$imagen" 2>&1) || estado=$?
[[ $estado == 1 && $salida == 'Panel cerrado. No se pudo verificar el arranque.' ]]
printf 'Imagen local %s\nFuentes %s\nSin configuración permanece cerrada.\n' "$imagen" "$antes"
