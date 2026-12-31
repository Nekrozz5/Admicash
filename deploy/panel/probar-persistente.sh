#!/usr/bin/env bash
# Exclusivamente local. Todo el estado de la prueba vive en el espacio de bwrap.
set -euo pipefail
umask 077
export GIT_OPTIONAL_LOCKS=0
[[ $# -le 1 && $EUID -ne 0 && -d node_modules && ! -L node_modules ]]
modo=${1:-persistente}
[[ $modo == persistente || $modo == ventana ]]
[[ "$PWD" == "$(git rev-parse --show-toplevel)" ]]
nodo=$(dirname "$(dirname "$(readlink -f "$(command -v node)")")")
postgres=$(pg_config --bindir)
[[ "$postgres" == /usr/lib/postgresql/*/bin && -x "$postgres/pg_ctl" ]]
archivos=(database server lib scripts tests/entrada-panel deploy/panel package.json)
extra=()
aislar=(bwrap --unshare-all)
if [[ $modo == ventana ]]; then
    # Chromium necesita una interfaz adicional para que navigator.onLine sea cierto.
    # Solo existe dentro de un espacio de red sin enlaces ni rutas al exterior.
    aislar=(unshare --user --map-current-user --net --keep-caps /bin/bash -euc '
        [[ $(readlink /proc/self/ns/net) != "$1" && $(ip -o link | wc -l) -eq 1 ]]
        shift
        ip link set lo up
        ip link add lab0 type dummy
        ip addr add 192.0.2.2/32 dev lab0
        ip link set lab0 up
        [[ -z "$(ip route show)" && -z "$(ip -6 route show default)" ]]
        exec setpriv --ambient-caps=-all --inh-caps=-all bwrap \
            --unshare-user --unshare-pid --unshare-ipc --unshare-uts "$@"
    ' ventana "$(readlink /proc/self/ns/net)")
    nginx=$(type -P nginx) || { echo 'Hace falta Nginx en PATH.' >&2; exit 1; }
    pw=$(realpath -e "${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}")
    [[ -d $pw && -n $(find "$pw" -mindepth 1 -maxdepth 1 -name 'chromium_headless_shell-*' -print -quit) ]]
    extra=(--ro-bind "$nginx" /run/nginx --ro-bind "$pw" /pw --setenv PLAYWRIGHT_BROWSERS_PATH /pw)
    archivos+=(app components public jsconfig.json package-lock.json next.config.js tailwind.config.js
        postcss.config.js proxy.js instrumentation.js)
fi
# Solo fuentes del repositorio. Sin entorno local, historiales ni directorios de datos.
git ls-files -co --exclude-standard -z -- "${archivos[@]}" |
    tar -cf - --null --files-from=- |
    env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin LC_ALL=C.UTF-8 \
    "${aislar[@]}" --cap-drop ALL --new-session --die-with-parent \
    --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/sbin /sbin \
    --symlink usr/lib /lib --symlink usr/lib64 /lib64 --ro-bind /etc /etc \
    --ro-bind-data 3 /etc/hosts --proc /proc --dev /dev --tmpfs /tmp --tmpfs /run --tmpfs /dev/shm \
    --tmpfs /lab --dir /lab/app --dir /lab/home --ro-bind "$PWD/node_modules" /lab/app/node_modules \
    --ro-bind "$nodo" /nodehome --setenv PATH "/nodehome/bin:$postgres:/usr/bin:/bin:/usr/sbin:/sbin" \
    --setenv HOME /lab/home --setenv TZ America/La_Paz --setenv NODE_ENV test \
    --setenv AWS_EC2_METADATA_DISABLED true --setenv NEXT_TELEMETRY_DISABLED 1 \
    --setenv PG_SSL false --setenv POS_PANEL_CLUSTER_EFIMERO /lab/db \
    "${extra[@]}" --ro-bind-data 4 /run/ensayo.sh --chdir /lab/app -- /bin/bash /run/ensayo.sh "$modo" \
    3<<<'127.0.0.1 localhost control.admicash.test' 4<<'LAB'
set -euo pipefail
umask 077
[[ $PWD == /lab/app && $HOME == /lab/home && $EUID -ne 0 ]]
[[ $(awk '/CapEff/{print $2}' /proc/self/status) == 0000000000000000 ]]
grep -q ' /lab .* - tmpfs ' /proc/self/mountinfo
[[ -z "$(ip route show)" && -z "$(ip -6 route show default)" ]]
if [[ $1 == ventana ]]; then
    [[ $(ip -o link | wc -l) -eq 2 ]]
    ip -details link show lab0 | grep -qw dummy
else
    [[ $(ip -o link | wc -l) -eq 1 ]]
fi
tar -xf - --no-same-owner
[[ ! -e .env && ! -e .env.local && ! -e .env.production && ! -e backups && ! -e .next ]]
echo 'Memoria temporal, solo red local aislada'
node --version
postgres --version
tiempo=100
casos=10
if [[ $1 == ventana ]]; then
    export POS_PANEL_NAVEGADOR=1
    tiempo=200
    casos=6
    openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=panel.admicash.test' \
        -addext 'subjectAltName=DNS:panel.admicash.test' -addext 'basicConstraints=critical,CA:FALSE' \
        -keyout /lab/panel.key -out /lab/panel.crt 2>/dev/null
    echo 'Compilando Next en la copia sin conexión'
    NODE_ENV=production npm_config_offline=true npm run build >/lab/build.log 2>&1 || {
        grep -E 'Error:|Module not found|Failed to compile' /lab/build.log | head -6 || :
        exit 1
    }
fi
mkdir /lab/socket
detener() {
    if [[ -e /lab/db/postmaster.pid ]]; then
        [[ $(sed -n '2p' /lab/db/postmaster.pid) == /lab/db ]]
        pg_ctl -D /lab/db -w -t 30 -m fast stop >/dev/null
    fi
    [[ ! -e /lab/db/postmaster.pid ]]
    echo 'PostgreSQL detenido'
}
trap detener EXIT
for nombre in tls otra; do
    openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=control.admicash.test' \
        -addext 'subjectAltName=DNS:control.admicash.test' \
        -keyout /lab/"$nombre".key -out /lab/"$nombre".crt 2>/dev/null
done
initdb --no-locale -E UTF8 --auth-local=peer --auth-host=reject -D /lab/db >/dev/null
printf 'hostssl control_plane admicash_panel_web 127.0.0.1/32 scram-sha-256\n' >/lab/hba
cat /lab/db/pg_hba.conf >>/lab/hba
pg_ctl -D /lab/db -l /lab/log -w -t 40 \
    -o "-c listen_addresses=127.0.0.1 -c unix_socket_directories=/lab/socket -c unix_socket_permissions=0700 -p 5432 -c hba_file=/lab/hba -c ssl=on -c ssl_cert_file=/lab/tls.crt -c ssl_key_file=/lab/tls.key -c log_min_error_statement=panic" start >/dev/null
estado=0
timeout --kill-after=20s "${tiempo}s" node --test --test-concurrency=1 tests/entrada-panel/persistente.test.cjs >/lab/prueba.log 2>&1 || estado=$?
grep -E '^[[:space:]]*((not )?ok [0-9]+ - |# (tests |pass |fail |skipped |cancelled |todo |duration_ms ))' /lab/prueba.log || :
if [[ $estado != 0 ]]; then
    grep -E '^# +VENTANA [12] (selector|flujo) deshabilitado -?[0-9]+ alertas -?[0-9]+( [a-z0-9-]+)*$' /lab/prueba.log || :
    grep -oE "(tests/|deploy/|database/|server/|scripts/)[a-z0-9_./-]+\.c?js:[0-9]+:[0-9]+|code: '[A-Z0-9_]+'|[a-zA-Z]+Error|ERR_[A-Z_]+|ECONNREFUSED|ENOENT|EACCES|expected: (true|false|[0-9]{1,3})$|actual: (true|false|[0-9]{1,3})$" /lab/prueba.log | sort -u || :
    exit "$estado"
fi
grep -qx "# pass $casos" /lab/prueba.log
grep -qx '# fail 0' /lab/prueba.log
grep -qx '# skipped 0' /lab/prueba.log
restantes=$(psql -XAt -h /lab/socket -d postgres -c "SELECT count(*) FROM pg_stat_activity WHERE backend_type='client backend' AND pid<>pg_backend_pid()")
echo "Conexiones adicionales=$restantes"
[[ $restantes == 0 ]]
LAB
