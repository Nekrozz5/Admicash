#!/usr/bin/env bash
# PANEL-001 y BKP-001. Todo el clúster se crea en memoria dentro del espacio privado.
set -euo pipefail
umask 077
[[ $# == 1 && "$1" == --confirmar-laboratorio && $EUID -ne 0 ]] || exit 64
[[ $PWD == "$(git rev-parse --show-toplevel)" && -d node_modules && ! -L node_modules ]]
pg=$(pg_config --bindir)
[[ $pg =~ ^/usr/lib/postgresql/(16|17|18)/bin$ ]]
nodo=$(dirname "$(dirname "$(readlink -f "$(type -P node)")")")
[[ $nodo == /usr || $nodo == "$HOME"/.nvm/versions/node/* ]]

# No montar el árbol entero ni tomar del entorno parámetros de una conexión existente.
fuentes() {
    git ls-files -co --exclude-standard -z -- database server scripts lib package.json \
        deploy/panel/rol-pos.cjs tests/entrada-panel/custodia-pos.cjs tests/continuidad/ventana.test.cjs |
    while IFS= read -r -d '' f; do
        [[ -f $f && ! -L $f ]]
        case "$f" in
            *.js|*.cjs|package.json) printf '%s\0' "$f" ;;
        esac
    done
}
fuentes | tar -cf - --null --files-from=- |
    env -i PATH=/usr/bin:/bin LC_ALL=C.UTF-8 timeout --kill-after=12s 150s bwrap \
        --unshare-all --new-session --die-with-parent --cap-drop ALL \
        --ro-bind /usr /usr --ro-bind /etc /etc --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
        --symlink usr/bin /bin --symlink usr/sbin /sbin --dev /dev --proc /proc \
        --tmpfs /tmp --tmpfs /run --tmpfs /dev/shm --tmpfs /lab --dir /lab/home --dir /lab/app \
        --ro-bind "$nodo" /nodo --ro-bind "$PWD/node_modules" /lab/app/node_modules \
        --setenv PATH "/nodo/bin:$pg:/usr/bin:/bin" --setenv HOME /lab/home --setenv TZ UTC \
        --setenv PANEL_HABILITADO false --setenv PG_SSL false --setenv NODE_ENV test \
        --setenv PGHOST /lab/socket --setenv PGPORT 5432 --setenv AWS_EC2_METADATA_DISABLED true \
        --chdir /lab/app --ro-bind-data 3 /run/laboratorio.sh -- /bin/bash /run/laboratorio.sh 3<<'INTERNO'
set -euo pipefail
umask 077
[[ $EUID -ne 0 && $PWD == /lab/app && -z $(ip route show) && $(ip -o link | wc -l) == 1 ]]
[[ $(awk '/CapEff/{print $2}' /proc/self/status) == 0000000000000000 ]]
grep -q ' /lab .* - tmpfs ' /proc/self/mountinfo
tar -xf -
mkdir /lab/socket
detener() {
    if [[ -s /lab/db/postmaster.pid ]]; then
        [[ "$(sed -n '2p' /lab/db/postmaster.pid)" == /lab/db ]]
        pg_ctl -D /lab/db -m fast -w stop >/dev/null
    fi
    [[ ! -e /lab/db/postmaster.pid ]]
    echo 'Laboratorio detenido'
}
trap detener EXIT
initdb --no-locale -E UTF8 --auth-local=trust --auth-host=reject -D /lab/db -U laboratorio >/dev/null
pg_ctl -D /lab/db -o "-c listen_addresses='' -c unix_socket_directories=/lab/socket -c unix_socket_permissions=0700 -c log_min_error_statement=panic" \
    -l /lab/motor.log -w start >/dev/null
psql -X -U laboratorio -d postgres -v ON_ERROR_STOP=1 -q <<'SQL'
CREATE ROLE operador LOGIN CREATEROLE;
CREATE DATABASE control_plane OWNER operador;
REVOKE TEMPORARY ON DATABASE control_plane FROM PUBLIC;
SQL
node --test --test-concurrency=1 tests/entrada-panel/custodia-pos.cjs tests/continuidad/ventana.test.cjs
INTERNO
