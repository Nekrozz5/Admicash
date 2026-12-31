#!/usr/bin/env bash
# Laboratorio optativo de C. Sin Docker, red externa ni montajes de escritura del host.
set -euo pipefail
umask 077
modo=replica
if [[ $# == 2 && $2 == --desde-copia ]]; then
  modo=copia
elif [[ $# != 1 ]]; then
  modo=invalido
fi
if [[ ${1-} != --confirmar-laboratorio || $modo == invalido ]]; then
  echo 'Uso desde la raíz del proyecto: bash tests/continuidad/ejecutar.sh --confirmar-laboratorio [--desde-copia]' >&2
  exit 64
fi
[[ $EUID -ne 0 && $PWD == "$(git rev-parse --show-toplevel)" ]]
for programa in bwrap unshare setpriv ip tar node pg_config; do
  command -v "$programa" >/dev/null || { echo "Falta $programa" >&2; exit 69; }
done
pg=$(pg_config --bindir)
nodebin=$(dirname "$(readlink -f "$(command -v node)")")
navegadores=$(realpath -e "$HOME/.cache/ms-playwright")
[[ $pg == /usr/lib/postgresql/*/bin && -d node_modules && ! -L node_modules ]]
for programa in pg_ctl postgres pg_basebackup pg_verifybackup initdb psql; do
  [[ -x "$pg/$programa" ]] || { echo "Falta $programa" >&2; exit 69; }
done

# Solo código del árbol de trabajo. Nunca montar el repositorio, el perfil ni .env.
fuentes() {
  git ls-files -z --cached --others --exclude-standard -- app components database lib public server \
    scripts tests/continuidad tests/e2e/helpers tests/postgres-fixture.js package.json package-lock.json \
    jsconfig.json next.config.js playwright.config.js instrumentation.js postcss.config.js proxy.js tailwind.config.js |
  while IFS= read -r -d '' archivo; do
    [[ -f "$archivo" && ! -L "$archivo" ]] || exit 65
    case "$archivo" in
      */.env*|*/backups/*|*.pem|*.key|*.dump|*.log) exit 65 ;;
      *) printf '%s\0' "$archivo" ;;
    esac
  done
}
fuentes | tar -cf - --null --files-from=- |
  env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin LC_ALL=C.UTF-8 \
  unshare --user --map-current-user --net --keep-caps /bin/bash -euc '
    ip link set lo up
    # Chromium considera sin conexión un equipo que solo tiene loopback.
    ip link add lab0 type dummy
    ip addr add 192.0.2.2/32 dev lab0
    ip link set lab0 up
    [[ -z "$(ip route show)" && -z "$(ip -6 route show default)" ]]
    exec setpriv --ambient-caps=-all --inh-caps=-all bwrap \
      --unshare-user --unshare-pid --unshare-ipc --unshare-uts --die-with-parent --new-session \
      --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/sbin /sbin \
      --symlink usr/lib /lib --symlink usr/lib64 /lib64 --ro-bind /etc /etc \
      --proc /proc --dev /dev --tmpfs /tmp --tmpfs /run --tmpfs /dev/shm \
      --tmpfs /lab --dir /lab/app --dir /lab/home --ro-bind "$1/node_modules" /lab/app/node_modules \
      --ro-bind "$2" /nodebin --ro-bind "$3" /pw \
      --setenv PATH "/nodebin:$4:/usr/bin:/bin:/usr/sbin:/sbin" \
      --setenv HOME /lab/home --setenv TZ America/La_Paz --setenv PLAYWRIGHT_BROWSERS_PATH /pw \
      --setenv AWS_EC2_METADATA_DISABLED true --setenv NEXT_TELEMETRY_DISABLED 1 \
      --setenv REPORTE_DIARIO_MODO off --setenv PGSSLMODE disable --setenv D08_MODO "$5" \
      --chdir /lab/app -- /bin/bash -euc "tar -xf - --no-same-owner && exec bash tests/continuidad/interno.sh"
  ' continuidad "$PWD" "$nodebin" "$navegadores" "$pg" "$modo"
