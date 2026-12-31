#!/usr/bin/env bash
set -euo pipefail
export AWS_PROFILE=jairo-admin
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/aws-guard.sh"
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/candidata.sh"

TAG="${1:-}"
COMMIT="${2:-}"
REGION="us-east-2"
REPOSITORY="programa-cajas"
TARGET_ACCOUNT_ID=195920580707
REGISTRY="${TARGET_ACCOUNT_ID}.dkr.ecr.${REGION}.amazonaws.com"
IMAGE="${REGISTRY}/${REPOSITORY}"

# Candidato de mantenimiento para la web v3.13.3. No incluye un build de la web.
RESTORE_TAG=restore-3.13.3-r5
prepare_restore() (
  set -euo pipefail
  local base=programa-cajas:v3.13.3 context
  docker info >/dev/null
  [[ $(docker image inspect "$base" --format '{{.Id}}') == sha256:6e8863e11d7d842c47ab0a582ce28afa54e9f5f5c8fb847d596fde092e82dcb4 ]] || {
    echo "La imagen base local difiere de v3.13.3 de ECR." >&2
    exit 1
  }
  context=$(mktemp -d)
  trap 'rm -rf -- "$context"' EXIT
  cd "$(dirname "${BASH_SOURCE[0]}")/.."
  # La base publicada contiene módulos de sesión y autenticación de otra revisión.
  # Limitar las fuentes nuevas a esta lista explícita, incluso antes de incorporarlas a Git.
  local -a sources tools=(
    scripts/{autorizar-recuperacion,backup-postgres,restore-postgres,control-recovery,recovery-snapshot,migrate-registered-tenants,supervisar-copias}.js
    scripts/lib/{actividad-respaldo,senal-respaldo,vigilar-actividad,comprobantes-copias,objetivos-recuperacion,pareja-recuperacion}.js
  )
  git ls-files -z -- 'database/*.js' 'lib/*.js' 'server/*.js' > "$context/lista"
  git ls-files -z --cached --others --exclude-standard -- "${tools[@]}" >> "$context/lista"
  mapfile -d '' -t sources < "$context/lista"
  rm "$context/lista"
  local file
  for file in "${sources[@]}"; do
    [[ -f $file && ! -L $file ]] || { echo "Fuente inválida: $file" >&2; exit 1; }
    install -Dm644 "$file" "$context/$file"
  done
  for file in database/migraciones-{tenant,control}.js server/{lib/sesion,tenancy/tenant-registry,repositories/auth.repo}.js "${tools[@]}"; do
    [[ -f $context/$file ]] || { echo "Falta la fuente de mantenimiento $file" >&2; exit 1; }
  done
  # El directorio privado exterior sigue en 0700 incluso con umask 077.
  find "$context" -mindepth 1 -type d -exec chmod 0755 {} +
  docker build --pull=false --network=none --platform=linux/amd64 --provenance=false \
    --iidfile "$context/image-id" -f - "$context" <<'EOF'
FROM programa-cajas:v3.13.3
HEALTHCHECK NONE
COPY database/ /app/database/
COPY server/ /app/server/
COPY lib/ /app/lib/
COPY scripts/ /app/scripts/
USER root
RUN mkdir -p /app/backups && chmod 0700 /app/backups && chown node:node /app/backups
USER node
CMD ["node","-e","console.error('Se requiere un comando de mantenimiento');process.exitCode=1"]
EOF
  local id anterior
  id=$(docker image inspect "$(cat "$context/image-id")" --format '{{.Id}}')
  sha256sum "${sources[@]}" | docker run --pull never --rm -i --network none --read-only --cap-drop ALL \
    "$id" sha256sum -c -
  docker run --pull never --rm --network none --read-only --cap-drop ALL "$id" \
    node -e "for (const ruta of process.argv.slice(1)) require('./' + ruta)" "${tools[@]}" server/lib/sesion.js
  anterior=$(docker image ls --no-trunc -q "${REPOSITORY}:${RESTORE_TAG}")
  if [[ -z $anterior ]]; then
    docker tag "$id" "${REPOSITORY}:${RESTORE_TAG}"
  elif [[ $anterior != "$id" ]]; then
    echo "La etiqueta local $RESTORE_TAG ya identifica otra imagen. Revisa la versión." >&2
    exit 1
  fi
  printf 'Imagen preparada para el ensayo local. RESTORE_DIGEST=%s\n' "$id"
)

if [[ $TAG == --prepare-restore && $# == 1 ]]; then
  prepare_restore
  exit 0
fi

if command -v aws >/dev/null 2>&1; then
  AWS_CLI="aws"
elif command -v aws.exe >/dev/null 2>&1; then
  AWS_CLI="aws.exe"
else
  echo "No se encontro AWS CLI. Instala aws en WSL o habilita aws.exe." >&2
  exit 1
fi

# Evita el helper de credenciales de Windows, que puede fallar desde WSL.
DOCKER_CONFIG_TMP="$(mktemp -d)"
trap 'rm -rf "$DOCKER_CONFIG_TMP"' EXIT
export DOCKER_CONFIG="$DOCKER_CONFIG_TMP"

# Se conserva la ruta anterior de publicación verificada para la revisión previa.
if [[ $TAG == restore-3.13.3-r2 || $TAG == restore-3.13.3-r4 ]]; then RESTORE_TAG=$TAG; fi
if [[ ! "$TAG" =~ ^(v[0-9]+\.[0-9]+\.[0-9]+|build-[A-Za-z0-9._-]+)$ && ! ( $TAG == "$RESTORE_TAG" && $# == 1 ) ]]; then
  echo "Uso: $0 vMAJOR.MINOR.PATCH [commit] | --prepare-restore | $RESTORE_TAG" >&2
  exit 1
fi

reject_exported_credentials
es_panel=false
if [[ ${TAG,,} == build-panel* ]]; then
  cd -- "$(dirname "${BASH_SOURCE[0]}")/.."
  source deploy/panel/publicacion.sh
  [[ $# == 1 ]] || {
    echo 'Las imágenes de panel solo admiten la etiqueta ensayada, sin alias.' >&2
    exit 1
  }
  seleccionar_imagen_panel "$TAG"
  es_panel=true
fi
source_image="${REPOSITORY}:${TAG}"
es_candidata=false
if [[ $TAG == "$CANDIDATA_WEB" || $TAG == "$CANDIDATA_ENTRADA" ]]; then
  [[ $# == 1 ]] || { echo 'La candidata solo publica su etiqueta ensayada.' >&2; exit 1; }
  es_candidata=true
elif [[ $TAG == build-demo-* ]]; then
  [[ $# == 1 && ${DEMO_DIGEST-} =~ ^sha256:[0-9a-f]{64}$ ]] || {
    echo "La demo requiere el digest local ensayado." >&2
    exit 1
  }
  [[ $(docker image inspect "$source_image" --format '{{.Id}}') == "$DEMO_DIGEST" ]] || {
    echo "La imagen cambió desde el ensayo. Detenida la publicación." >&2
    exit 1
  }
  source_image=$DEMO_DIGEST
fi
if [[ $TAG == "$RESTORE_TAG" ]]; then
  [[ ${RESTORE_DIGEST-} =~ ^sha256:[0-9a-f]{64}$ ]] || {
    echo "Indica RESTORE_DIGEST con el identificador de la imagen ensayada." >&2
    exit 1
  }
  [[ $(docker image inspect "$source_image" --format '{{.Id}}') == "$RESTORE_DIGEST" ]] || {
    echo "La imagen local difiere de RESTORE_DIGEST. Detenida la publicación." >&2
    exit 1
  }
  source_image=$RESTORE_DIGEST
fi
CURRENT_ARN=$("$AWS_CLI" sts get-caller-identity --profile "$AWS_PROFILE" --region "$REGION" --query Arn --output text)
EXPECTED_ARN="arn:aws:iam::${TARGET_ACCOUNT_ID}:user/jairo-admin"
if [[ "$CURRENT_ARN" != "$EXPECTED_ARN" ]]; then
  echo "Identidad AWS incorrecta: se esperaba ${EXPECTED_ARN}, credenciales actuales ${CURRENT_ARN}." >&2
  exit 1
fi
docker info >/dev/null
if [[ $es_panel == true ]]; then
  plan_publicacion_panel
  "$AWS_CLI" ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "$REGISTRY"
  docker tag "$PANEL_ID" "${IMAGE}:${PANEL_TAG}"
  comprobar_imagen_panel "${IMAGE}:${PANEL_TAG}"
  docker push "${IMAGE}:${PANEL_TAG}"
  comprobar_imagen_panel_remota
  exit 0
fi
if [[ $es_candidata == true ]]; then
  verificar_candidata
  source_image=$ID_WEB_ENSAYADA
  if [[ $TAG == "$CANDIDATA_ENTRADA" ]]; then source_image=$ID_ENTRADA_ENSAYADA; fi
fi
"$AWS_CLI" ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "$REGISTRY"

if [[ $es_candidata == false && $TAG != "$RESTORE_TAG" && $TAG != build-demo-* ]]; then
  docker build -t "${REPOSITORY}:${TAG}" .
fi
docker tag "$source_image" "${IMAGE}:${TAG}"
docker push "${IMAGE}:${TAG}"

if [[ $TAG == "$RESTORE_TAG" || $es_candidata == true ]]; then
  remote=$("$AWS_CLI" ecr describe-images --repository-name "$REPOSITORY" --image-ids "imageTag=$TAG" \
    --region "$REGION" --query 'imageDetails[0].imageDigest' --output text)
  [[ $remote == "$source_image" ]] || {
    echo "El digest publicado en ECR difiere del ensayado. No despliegues esta imagen." >&2
    exit 1
  }
  printf 'Digest verificado en ECR: %s\n' "$remote"
  exit 0
fi

if [[ -n "$COMMIT" ]]; then
  if [[ ! "$COMMIT" =~ ^[A-Za-z0-9._-]+$ ]]; then
    echo "Commit invalido." >&2
    exit 1
  fi
  docker tag "${REPOSITORY}:${TAG}" "${IMAGE}:commit-${COMMIT}"
  docker push "${IMAGE}:commit-${COMMIT}"
fi

"$AWS_CLI" ecr describe-images \
  --repository-name "$REPOSITORY" \
  --image-ids "imageTag=${TAG}" \
  --region "$REGION"
