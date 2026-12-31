#!/usr/bin/env bash
# Aislamiento de D08. Solo imágenes locales e identificadores de esta ejecución.
set -euo pipefail
cd -- "$(dirname "${BASH_SOURCE[0]}")/../.."
docker info >/dev/null
img=${RESTORE_DIGEST:?Falta RESTORE_DIGEST para el ensayo local.}
[[ $img =~ ^sha256:[0-9a-f]{64}$ ]]
pgimg=sha256:4e6e670bb069649261c9c18031f0aded7bb249a5b6664ddec29c013a89310d50
revision=${RESTORE_REVISION:-r5}
[[ $revision == r4 || $revision == r5 ]]
[[ $(docker image inspect "programa-cajas:restore-3.13.3-$revision" --format '{{.Id}}') == "$img" ]]
cid=$(docker run --detach --rm --pull never --network none --read-only --user postgres --cap-drop ALL \
  --tmpfs /tmp:rw,nosuid,nodev,mode=1777 --mount type=volume,destination=/var/run/postgresql \
  --entrypoint /bin/sh "$pgimg" -ec '
    umask 077
    initdb -D /tmp/pg --no-locale -E UTF8 --auth-local=trust --auth-host=reject >/dev/null
    exec postgres -D /tmp/pg -c listen_addresses= -c unix_socket_directories=/var/run/postgresql \
      -c unix_socket_permissions=0777 -c log_min_error_statement=panic')
titular=
limpiar_ensayo() {
  if [[ -n $titular ]]; then docker stop -t 5 "$titular" >/dev/null 2>&1 || true; fi
  docker stop -t 15 "$cid" >/dev/null
}
trap limpiar_ensayo EXIT
for i in {1..30}; do
  if docker exec -u postgres "$cid" pg_isready -q -h /var/run/postgresql; then break; fi
  sleep 1
done
consulta() { docker exec -u postgres "$cid" psql -h /var/run/postgresql -XAt -v ON_ERROR_STOP=1 -d postgres -c "$1"; }
[[ $(consulta 'SHOW data_directory') == /tmp/pg && $(consulta 'SHOW server_version_num') == 160013 ]]

ejecutor=tests/continuidad/relevo-actividad.cjs
opciones=(
  --rm --pull never --network none --read-only --cap-drop ALL
  --cpus 0.5 --memory 1024m --memory-swap 1024m --tmpfs /tmp:rw,nosuid,nodev,mode=1777
  --volumes-from "$cid":ro --mount "type=bind,source=$PWD/tests,target=/app/tests,readonly"
  -e NODE_ENV=test -e AWS_EC2_METADATA_DISABLED=true
  -e POSTGRES_TEST_URL='postgresql:///postgres?host=/var/run/postgresql&port=5432&user=postgres&sslmode=disable'
)
# Comprobar que la ruta persistente no existe por defecto en la candidata.
docker run "${opciones[@]}" "$img" node "$ejecutor" sin-montaje
# El titular inicializa el volumen con los permisos de /app/backups. Cada vigilante
# lo monta en una ruta que falta en la imagen y usa /tmp para el trabajo.
titular=$(docker run --detach "${opciones[@]}" --mount type=volume,destination=/app/backups \
  "$img" sh -ec 'trap "exit 0" TERM; while :; do sleep 1; done')
volumen=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/app/backups"}}{{.Name}}{{end}}{{end}}' "$titular")
[[ $volumen =~ ^[a-f0-9]{64}$ ]]
docker exec "$titular" node "$ejecutor" preparar &
preparacion=$!
for i in {1..30}; do
  if docker exec "$titular" test -s /tmp/preparado; then break; fi
  kill -0 "$preparacion"
  sleep 1
done
prefijo=$(docker exec "$titular" cat /tmp/preparado)
[[ $prefijo =~ ^pos_f3_[a-f0-9]{20}$ ]]
ronda() {
  docker run "${opciones[@]}" --mount "type=volume,source=$volumen,destination=/app/estado-d08" \
    "$img" node "$ejecutor" "$1" "$prefijo"
}
ronda inicial
ronda sin-cambios
salida=0
ronda corte || salida=$?
[[ $salida == 86 ]] || { echo "No se observó la interrupción esperada ($salida)." >&2; exit 1; }
echo "Envío simulado interrumpido antes del acuse."
ronda relevo
ronda segundo-relevo
docker exec "$titular" touch /tmp/fin
wait "$preparacion"
bases=$(consulta 'select count(*) from pg_database where not datistemplate and datname<>current_database()')
clientes=$(consulta 'select count(*) from pg_stat_activity where datname is not null and pid<>pg_backend_pid()')
echo "bases=$bases clientes=$clientes"
[[ $bases == 0 && $clientes == 0 ]]
docker stop -t 5 "$titular" >/dev/null
titular=
# Docker puede terminar de retirar el volumen después de devolver el control de stop.
for i in {1..25}; do
  existente=$(docker volume ls -q --filter "name=^$volumen$")
  [[ -n $existente ]] || break
  sleep 0.4
done
[[ -z $existente ]] || { echo "No se confirmó la retirada del volumen de prueba." >&2; exit 1; }
echo "El volumen anónimo se retiró al finalizar."
