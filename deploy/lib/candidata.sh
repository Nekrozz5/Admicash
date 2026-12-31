# Pareja para actualizar una web que ya tiene la demo separada.
CANDIDATA_WEB=v3.14.0
CANDIDATA_ENTRADA=build-demo-entrada-3-14-0
CANDIDATA_REGISTRO=scratch/candidata-$CANDIDATA_WEB.txt

# Solo material de compilación. Excluir incluso los archivos locales ignorados
# dentro de los directorios de fuentes y limitar las extensiones admitidas.
fuentes_web() {
  git ls-files -co --exclude-standard -z -- Dockerfile .dockerignore package.json package-lock.json \
    next.config.js postcss.config.js tailwind.config.js proxy.js jsconfig.json instrumentation.js \
    app components database lib public scripts server |
    LC_ALL=C sort -zu |
    while IFS= read -r -d '' ruta; do
      [[ -f $ruta && ! -L $ruta ]] || { echo "Fuente ausente o simbólica" >&2; return 1; }
      case $ruta in
        Dockerfile|.dockerignore|*.js|*.jsx|*.css|*.json|*.svg) printf '%s\0' "$ruta" ;;
        *) echo "Revisa el tipo de fuente antes de empaquetarlo." >&2; return 1 ;;
      esac
    done
}

fuentes_entrada() {
  printf '%s\0' deploy/demo/Dockerfile.entrada deploy/demo/entrada.conf
}

huella_candidata() {
  { fuentes_web && fuentes_entrada && printf '%s\0' deploy/lib/candidata.sh deploy/lib/comprobar-candidata.cjs; } |
    xargs -0 sha256sum -- | sha256sum | cut -d' ' -f1
}

id_candidata() {
  docker image inspect --format '{{.Id}}' "programa-cajas:$1"
}

ensayar_candidata() (
  set -euo pipefail
  umask 077
  local huella web entrada id app='' proxy='' sesion archivo
  [[ v$(package_version) == "$CANDIDATA_WEB" ]] || die 'Versión ajena a esta candidata.'
  node -e "const l=require('./package-lock.json'),v=require('./package.json').version;
    if (l.version!==v || l.packages[''].version!==v) process.exit(1)"
  huella=$(huella_candidata)
  [[ $huella =~ ^[a-f0-9]{64}$ ]] || die 'No se pudieron identificar las fuentes.'
  local opciones=(--platform linux/amd64 --pull=false --provenance=false)
  fuentes_web | tar -cf - --null --files-from=- |
    docker build "${opciones[@]}" -t "programa-cajas:$CANDIDATA_WEB" -f Dockerfile -
  fuentes_entrada | tar -cf - --null --files-from=- |
    docker build "${opciones[@]}" --network none -t "programa-cajas:$CANDIDATA_ENTRADA" -f deploy/demo/Dockerfile.entrada -
  web=$(id_candidata "$CANDIDATA_WEB")
  entrada=$(id_candidata "$CANDIDATA_ENTRADA")
  [[ $web =~ ^sha256:[a-f0-9]{64}$ && $entrada =~ ^sha256:[a-f0-9]{64}$ && $entrada != "$web" ]]
  detener_candidata() {
    local id fallo=0
    for id in "$proxy" "$app"; do
      [[ -n $id ]] || continue
      if ! docker stop "$id" >/dev/null; then fallo=1; fi
    done
    return "$fallo"
  }
  trap 'detener_candidata' EXIT
  sesion=$(openssl rand -hex 48)
  app=$(SESSION_SECRET="$sesion" docker run --rm -d --network none --cap-drop ALL --init \
    -e SESSION_SECRET -e PORT=3001 -e HOSTNAME=0.0.0.0 -e PANEL_HABILITADO=false \
    -e TRUST_PROXY=true -e TENANCY_MODE=AWS_MULTI_TENANT -e TENANT_HOST_SUFFIX=admicash.com \
    -e REPORTE_DIARIO_MODO=off -e AWS_EC2_METADATA_DISABLED=true "$web")
  proxy=$(docker run --rm -d --network "container:$app" --cap-drop ALL "$entrada")
  docker exec -i "$app" node - "${CANDIDATA_WEB#v}" < deploy/lib/comprobar-candidata.cjs
  detener_candidata
  trap - EXIT
  [[ $(huella_candidata) == "$huella" && $(id_candidata "$CANDIDATA_WEB") == "$web" &&
     $(id_candidata "$CANDIDATA_ENTRADA") == "$entrada" ]] || die 'Cambiaron fuentes o imágenes durante el ensayo.'
  mkdir -p scratch
  archivo=$(mktemp "$CANDIDATA_REGISTRO.XXXXXXXX")
  printf '%s\n' "$huella" "$web" "$entrada" >"$archivo"
  mv -T -- "$archivo" "$CANDIDATA_REGISTRO"
  printf 'Fuentes %s\nWeb %s %s\nEntrada %s %s\n' "$huella" "$CANDIDATA_WEB" "$web" "$CANDIDATA_ENTRADA" "$entrada"
)
