#!/usr/bin/env bash
# Entrada interna en el espacio de procesos y montajes temporal.
set -euo pipefail
umask 077
[[ $PWD == /lab/app && $HOME == /lab/home && $EUID -ne 0 ]]
[[ $(awk '/CapEff/{print $2}' /proc/self/status) == 0000000000000000 ]]
grep -q ' /lab .* - tmpfs ' /proc/self/mountinfo
[[ -z "$(ip route show)" && -z "$(ip -6 route show default)" && $(ip -o link | wc -l) -eq 2 ]]
[[ ! -e .env && ! -e .env.local && ! -e .git ]]
node --version
postgres --version
pg_basebackup --version
pg_verifybackup --version
mkdir /lab/{origen,replica} /lab/{origen,replica}/s
ln -s /lab/origen/s /lab/activo
detener() {
  local dir
  for dir in /lab/{replica,origen}/db; do
    if [[ -e $dir/postmaster.pid ]]; then
      [[ $(sed -n '2p' "$dir/postmaster.pid") == "$dir" ]]
      pg_ctl -D "$dir" -w -t 30 -m fast stop >/dev/null
    fi
    [[ ! -e $dir/postmaster.pid ]]
  done
  echo 'Servidores del laboratorio detenidos.'
}
trap detener EXIT

initdb --no-locale -E UTF8 --auth-local=peer --auth-host=reject -D /lab/origen/db >/dev/null
pg_ctl -D /lab/origen/db -l /lab/origen/log -w -t 40 \
  -o "-c listen_addresses='' -c unix_socket_directories=/lab/origen/s -c unix_socket_permissions=0700 -c log_min_error_statement=panic -p 55421" start >/dev/null
export POSTGRES_TEST_URL="postgresql:///postgres?host=/lab/activo&port=55421&user=$(id -un)&sslmode=disable"
[[ $(psql -XAt "$POSTGRES_TEST_URL" -c "SELECT current_setting('data_directory') WHERE inet_server_addr() IS NULL AND current_setting('listen_addresses')=''") == /lab/origen/db ]]

# Conservar solo hitos y ubicaciones de fallo. Todo el material del navegador se queda en /lab.
estado=0
timeout --kill-after=20s 360s node tests/continuidad/lote.cjs >/lab/prueba.log 2>&1 || estado=$?
grep -E '^(CONTINUIDAD_C |Running [0-9]+ tests? using |  [0-9]+ (passed|failed)|FALLO_C )' /lab/prueba.log || :
if ((estado != 0)); then
  grep -oE 'tests/continuidad/[a-z.-]+\.cjs:[0-9]+:[0-9]+' /lab/prueba.log | sort -u || :
fi
restos=$(psql -XAt "$POSTGRES_TEST_URL" -c "SELECT count(*) FROM pg_database WHERE datname NOT IN ('postgres','template0','template1')")
clientes=$(psql -XAt "$POSTGRES_TEST_URL" -c "SELECT count(*) FROM pg_stat_activity WHERE backend_type='client backend' AND pid<>pg_backend_pid()")
echo "Bases sintéticas restantes $restos. Otros clientes $clientes. Salida $estado."
[[ $restos == 0 && $clientes == 0 ]]
exit "$estado"
