#!/usr/bin/env bash
set -euo pipefail
export AWS_PAGER=""
export AWS_PROFILE=jairo-admin
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/aws-guard.sh"

REGION=us-east-2
DB_ID=programa-cajas-dev-db
APP_SECRET_NAME=programa-cajas/dev/app
CLOUDFLARED_TOKEN_SECRET_NAME=programa-cajas/dev/cloudflared-token
TENANT_SECRET_PREFIX=programa-cajas/dev/tenants
PUBLIC_DOMAIN=admicash.com
TENANT_HOST_SUFFIX=pos.test
ALLOWED_ORIGINS="pos.test,*.pos.test"
DEFAULT_TENANT=cafeteria
ECS_STACK=ProgramaCajasEcsDev
LOG_GROUP=/ecs/programa-cajas-dev

NETWORK_STACK=ProgramaCajasNetworkDev
ECR_REPOSITORY=programa-cajas
TARGET_ACCOUNT_ID=195920580707
BACKUP_BUCKET="programa-cajas-dev-tenant-backups-${TARGET_ACCOUNT_ID}"
BACKUP_STACK=ProgramaCajasBackupDev
BACKUP_AUDIT_STACK=ProgramaCajasBackupAuditDev
BACKUP_AUDIT_TRAIL=programa-cajas-dev-backup-audit
export AWS_REGION="$REGION" AWS_DEFAULT_REGION="$REGION"

die() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

verify_target_account() {
  local actual expected="arn:aws:iam::${TARGET_ACCOUNT_ID}:user/jairo-admin"
  actual=$(aws sts get-caller-identity --profile "$AWS_PROFILE" --region "$REGION" --query Arn --output text) \
    || die "No se pudo verificar la identidad de AWS."
  [[ $actual == "$expected" ]] \
    || die "Identidad AWS incorrecta: se esperaba ${expected}, credenciales actuales ${actual}."
}

cd -- "${BASH_SOURCE[0]%/*}/.." || die "No se pudo abrir la raíz del repositorio."

require_commands() {
  local name
  for name in "$@"; do
    command -v "$name" >/dev/null || die "Falta la dependencia $name en WSL."
  done
}

package_version() {
  node -p "require('./package.json').version" || die "No se pudo leer la versión de package.json."
}

public_cidr() {
  local ip
  ip=$(curl -fsS --max-time 15 https://checkip.amazonaws.com) || die "No se pudo consultar la IP pública."
  node -e 'process.exit(require("node:net").isIPv4(process.argv[1]) ? 0 : 1)' "$ip" \
    || die "El servicio de IP pública no devolvió una IPv4 válida."
  printf '%s/32\n' "$ip"
}

rds_status() {
  aws rds describe-db-instances --db-instance-identifier "$DB_ID" \
    --query 'DBInstances[0].DBInstanceStatus' --output text \
    || die "No se pudo consultar el estado de RDS."
}

stack_query() {
  local stack=$1 query=$2 result
  if result=$(aws cloudformation describe-stacks --stack-name "$stack" \
    --query "$query" --output text 2>&1); then
    printf '%s\n' "$result"
  elif [[ $result == *'(ValidationError)'* && $result == *"Stack with id $stack does not exist"* ]]; then
    return 1
  else
    printf 'Error: no se pudo consultar el stack %s en CloudFormation.\n' "$stack" >&2
    return 2
  fi
}

ecs_outputs() {
  local outputs result
  outputs=$(stack_query "$ECS_STACK" "Stacks[0].[
    Outputs[?OutputKey=='ClusterName'].OutputValue | [0],
    Outputs[?OutputKey=='ServiceName'].OutputValue | [0],
    Outputs[?OutputKey=='AlbDnsName'].OutputValue | [0]
  ]") || {
    result=$?
    [[ $result == 1 ]] && return 1
    exit "$result"
  }
  read -r cluster service alb_dns <<< "$outputs"
  [[ -n $cluster && $cluster != None && -n $service && $service != None ]] \
    || die "Faltan outputs de ECS. Espera a que termine el despliegue."
  if [[ $alb_dns == None ]]; then alb_dns=; fi
}

network_output() {
  local key=$1 output
  output=$(stack_query "$NETWORK_STACK" "Stacks[0].Outputs[?OutputKey=='$key'].OutputValue | [0]") \
    || die "No se pudo obtener $key del stack de red."
  [[ -n $output && $output != None ]] || die "El stack de red no tiene el output $key."
  printf '%s\n' "$output"
}

service_details() {
  local details
  details=$(aws ecs describe-services --cluster "$cluster" --services "$service" \
    --query 'services[0].[taskDefinition,desiredCount,runningCount]' --output text) \
    || die "No se pudo consultar el servicio ECS."
  read -r task_definition desired running <<< "$details"
  [[ -n $task_definition && $task_definition != None ]] || die "El servicio ECS no tiene una definición de tarea."
}

cdk_context() {
  local tag=$1 tunnel_secret_arn=${2-} secret_arn rds_master_secret_arn cidr
  local host_suffix=$TENANT_HOST_SUFFIX allowed_origins=$ALLOWED_ORIGINS
  if [[ -n $tunnel_secret_arn ]]; then
    host_suffix=$PUBLIC_DOMAIN
    allowed_origins="$PUBLIC_DOMAIN,*.$PUBLIC_DOMAIN"
  fi
  cidr=$(public_cidr) || exit 1
  secret_arn=$(aws secretsmanager describe-secret --secret-id "$APP_SECRET_NAME" \
    --query ARN --output text 2>/dev/null) || die "No se pudo obtener el ARN del secreto de la aplicación."
  [[ $secret_arn == arn:* ]] || die "Secrets Manager no devolvió un ARN válido."
  rds_master_secret_arn=$(aws secretsmanager describe-secret --secret-id 'programa-cajas/dev/rds-master' \
    --query ARN --output text 2>/dev/null) || die "No se pudo obtener el ARN completo del secreto maestro de RDS."
  [[ $rds_master_secret_arn == arn:* ]] || die "Secrets Manager no devolvió un ARN válido para el secreto maestro de RDS."
  cdk_args=(--app 'node infra/bin/app.js'
    -c "imageTag=$tag" -c "appSecretArn=$secret_arn" -c "rdsMasterSecretArn=$rds_master_secret_arn" -c "allowedCidr=$cidr"
    -c "tenantHostSuffix=$host_suffix" -c "allowedOrigins=$allowed_origins"
    -c "backupBucketName=$BACKUP_BUCKET")
  if [[ -n $tunnel_secret_arn ]]; then
    cdk_args+=(-c "cloudflaredTokenSecretArn=$tunnel_secret_arn")
    if [[ ${AWS_DEV_ALB_MODE:-auto} != enabled && ${alb_mode:-disabled} == disabled ]]; then
      cdk_args+=(-c "demoTag=$DEMO_ECS_TAG" -c "entradaTag=$ENTRADA_TAG")
    fi
  fi
  if [[ -n ${RESTORE_PROBE_SECRET_NAME-} ]]; then
    die "Sustituye RESTORE_PROBE_SECRET_NAME por RESTORE_PAIR=actual o RESTORE_PAIR=historica."
  fi
  cdk_args+=(-c "restorePair=${RESTORE_PAIR:-actual}")
  if [[ ${RESTORE_PAIR:-actual} == piloto ]]; then
    cdk_args+=(-c "restorePilotSlug=$RESTORE_PILOT_SLUG")
  elif [[ -v RESTORE_PILOT_SLUG ]]; then
    die "El alias del piloto solo corresponde a RESTORE_PAIR=piloto."
  fi
  if [[ -n ${RECOVERY_IMAGE_TAG-} ]]; then
    cdk_args+=(-c "recoveryImageTag=$RECOVERY_IMAGE_TAG")
  fi
}

cloudflared_secret_arn() {
  local result
  if result=$(aws secretsmanager describe-secret --secret-id "$CLOUDFLARED_TOKEN_SECRET_NAME" \
    --query ARN --output text 2>&1); then
    [[ $result == arn:* ]] || die "Secrets Manager no devolvió un ARN válido para cloudflared."
    printf '%s\n' "$result"
  elif [[ $result != *'(ResourceNotFoundException)'* ]]; then
    die "No se pudo consultar el secreto de cloudflared en Secrets Manager."
  fi
}

wait_for_rds() {
  local state attempt=0
  state=$(rds_status) || exit 1
  if [[ $state == stopping ]]; then
    printf 'Esperando a que RDS se detenga.\n'
    while [[ $state == stopping ]]; do
      (( attempt < 60 )) || die "RDS sigue deteniéndose después de 20 minutos."
      sleep 20
      state=$(rds_status) || exit 1
      (( attempt += 1 ))
    done
  fi
  if [[ $state == stopped ]]; then
    printf 'Encendiendo RDS.\n'
    aws rds start-db-instance --db-instance-identifier "$DB_ID" >/dev/null \
      || die "No se pudo encender RDS."
  fi
  aws rds wait db-instance-available --db-instance-identifier "$DB_ID" \
    || die "RDS no llegó al estado available."
}

ensure_image() {
  local tag=$1 result
  if result=$(aws ecr describe-images --repository-name "$ECR_REPOSITORY" \
    --image-ids "imageTag=$tag" 2>&1); then
    printf 'La imagen %s ya existe en ECR (los tags son inmutables); si cambiaste el código o el Dockerfile, sube la versión en package.json\n' "$tag"
  elif [[ $result == *'(ImageNotFoundException)'* ]]; then
    bash deploy/push-ecr.sh "$tag" || die "No se pudo publicar la imagen $tag en ECR."
  else
    die "No se pudo verificar la imagen $tag en ECR."
  fi
}

# La imagen de mantenimiento tiene su propia versión. Conservar la web y la entrada desplegadas.
verificar_separacion_recovery() {
  local repo=$1 entrada=$2 demo estado revision coincidencias prefijo
  [[ $desired == 1 && $running == 1 ]] || die "La web debe estar operativa antes de comparar."
  coincidencias=$(aws ecs describe-task-definition --task-definition "$task_definition" \
    --query "taskDefinition.[length(containerDefinitions),length(containerDefinitions[?name=='Entrada' && image=='$repo:$entrada'])]" \
    --output text) || die "No se pudo verificar la entrada."
  [[ $coincidencias == $'3\t1' ]] || die "La entrada no corresponde a la web."
  prefijo=$(stack_query "$ECS_STACK" "Stacks[0].Parameters[?ParameterKey=='TenantSecretPrefix'].ParameterValue | [0]")
  [[ $prefijo == "$TENANT_SECRET_PREFIX" ]] || die "Cambió el prefijo de los negocios."
  demo=$(stack_query "$ECS_STACK" "Stacks[0].Outputs[?OutputKey=='DemoServiceName'].OutputValue | [0]")
  [[ $demo == "$ECS_STACK"-DemoService* && $demo != "$service" ]] || die "No se identificó la demo separada."
  estado=$(aws ecs describe-services --cluster "$cluster" --services "$demo" \
    --query 'services[0].[taskDefinition,desiredCount,runningCount,pendingCount]' --output text) \
    || die "No se pudo verificar la demo."
  revision=${estado%%$'\t'*}
  [[ -n $revision && $estado == "$revision"$'\t0\t0\t0' ]] || die "La demo debe estar apagada y sin tareas pendientes."
  coincidencias=$(aws ecs describe-task-definition --task-definition "$revision" \
    --query "taskDefinition.[length(containerDefinitions),length(containerDefinitions[?name=='Demo' && image=='$repo:$DEMO_ECS_TAG'])]" \
    --output text) || die "No se pudo verificar la imagen de la demo."
  [[ $coincidencias == $'1\t1' ]] || die "La imagen de la demo cambió."
}

# Prepara una revisión de mantenimiento en el stack existente, sin pasar por up.
# La ejecución del cambio revisado corresponde a otra intervención.
recovery() {
  local action=${1-} cluster service alb_dns task_definition desired running details web tunnels tunnel remote
  local -a cdk_args
  [[ $# == 1 && ( $action == diff || $action == plan ) ]] || die "Uso: recovery diff|plan"
  require_commands aws node npx curl
  if [[ ${RESTORE_PAIR:-actual} == piloto ]]; then
    [[ ${RECOVERY_IMAGE_TAG-} == restore-3.13.3-r5 ]] || die "El piloto requiere r5."
    node -e 'require("./scripts/lib/pareja-recuperacion").validarPiloto(process.env.RESTORE_PILOT_SLUG)' \
      || die "Alias de piloto no válido."
  elif [[ ${RESTORE_PAIR:-actual} != actual || -v RESTORE_PILOT_SLUG || ${RECOVERY_IMAGE_TAG-} == restore-3.13.3-r5 ]]; then
    die "Este plan requiere la pareja original o el piloto explícito con r5."
  fi
  local repo="$TARGET_ACCOUNT_ID.dkr.ecr.$REGION.amazonaws.com/$ECR_REPOSITORY"
  local ENTRADA_TAG=$ENTRADA_TAG AWS_DEV_ALB_MODE=disabled alb_mode=disabled
  local seleccion=${RECOVERY_IMAGE_TAG:-} RECOVERY_IMAGE_TAG=${RECOVERY_IMAGE_TAG:-restore-3.13.3-r2}
  case "$RECOVERY_IMAGE_TAG" in
    restore-3.13.3-r2|restore-3.13.3-r4|restore-3.13.3-r5) ;;
    *) die "Imagen de recuperación imprevista." ;;
  esac
  if [[ $action == plan ]]; then
    [[ ${RESTORE_DIGEST-} =~ ^sha256:[0-9a-f]{64}$ ]] || die "Indica RESTORE_DIGEST con el digest ensayado."
    remote=$(aws ecr describe-images --repository-name "$ECR_REPOSITORY" --image-ids "imageTag=$RECOVERY_IMAGE_TAG" \
      --query 'imageDetails[0].imageDigest' --output text) || die "No se pudo verificar la imagen en ECR."
    [[ $remote == "$RESTORE_DIGEST" ]] || die "El digest de ECR difiere del ensayado."
  fi
  ecs_outputs || die "No existe un servicio de desarrollo para comparar."
  service_details
  details=$(aws ecs describe-task-definition --task-definition "$task_definition" \
    --query "taskDefinition.[containerDefinitions[?name=='App'].image | [0],length(containerDefinitions[?name=='Cloudflared'])]" \
    --output text) \
    || die "No se pudo identificar la imagen web."
  read -r web tunnels <<< "$details"
  if [[ $web == "$repo:$CANDIDATA_WEB" || $web == "$repo:v3.14.0" ]]; then
    [[ -n $seleccion ]] || die "Indica RECOVERY_IMAGE_TAG para la web con entrada separada."
    ENTRADA_TAG=$CANDIDATA_ENTRADA
    if [[ $web == "$repo:v3.14.0" ]]; then ENTRADA_TAG=build-demo-entrada-3-14-0; fi
    verificar_separacion_recovery "$repo" "$ENTRADA_TAG"
  elif [[ $web != "$repo:v3.13.3" || $RECOVERY_IMAGE_TAG != restore-3.13.3-r2 ]]; then
    die "Pareja de web y mantenimiento sin verificar."
  fi
  tunnel=$(cloudflared_secret_arn) || exit 1
  [[ -z $alb_dns && $tunnels == 1 && -n $tunnel ]] || die "Este plan corresponde al servicio con túnel y sin ALB."
  cdk_context "${web##*:}" "$tunnel"
  cdk_args+=(-c disableDevAlb=true --exclusively)
  if [[ $action == diff ]]; then
    npx --no-install cdk diff "$ECS_STACK" "${cdk_args[@]}" --method=template
  else
    npx --no-install cdk deploy "$ECS_STACK" "${cdk_args[@]}" --method=prepare-change-set \
      --change-set-name "recovery-$(date -u +%Y%m%dT%H%M%SZ)" \
      --parameters "$ECS_STACK:TenantSecretPrefix=$TENANT_SECRET_PREFIX"
  fi
}

# La actualización parte de dos servicios existentes. Comprobar antes de
# arrancar RDS y sin reconstruir ni publicar imágenes desde este camino.
verificar_imagenes_remotas() {
  local cluster service alb_dns demo estado etiqueta digest esperado
  ecs_outputs || die 'No existe el despliegue separado que requiere la candidata.'
  demo=$(stack_query "$ECS_STACK" "Stacks[0].Outputs[?OutputKey=='DemoServiceName'].OutputValue | [0]")
  [[ -z $alb_dns && $demo == ProgramaCajasEcsDev-DemoService* && $demo != "$service" ]] \
    || die 'No se pudo confirmar la entrada sin ALB y la demo separada.'
  estado=$(aws ecs describe-services --cluster "$cluster" --services "$demo" \
    --query 'services[0].[desiredCount,runningCount,pendingCount]' --output text)
  [[ $estado == $'0\t0\t0' ]] || die 'La demo debe estar apagada y sin tareas pendientes.'
  for etiqueta in "$CANDIDATA_WEB" "$CANDIDATA_ENTRADA"; do
    esperado=$ID_WEB_ENSAYADA
    if [[ $etiqueta == "$CANDIDATA_ENTRADA" ]]; then esperado=$ID_ENTRADA_ENSAYADA; fi
    digest=$(aws ecr describe-images --repository-name "$ECR_REPOSITORY" --image-ids "imageTag=$etiqueta" \
      --query 'imageDetails[0].imageDigest' --output text)
    [[ $digest == "$esperado" ]] || die "ECR difiere del ensayo de $etiqueta."
  done
}

# El despliegue de la web no elige otra pareja ni revierte el mantenimiento.
conservar_mantenimiento() {
  local estado respaldo control migracion restauracion tarea datos seleccion etiqueta pareja piloto
  local repo="$TARGET_ACCOUNT_ID.dkr.ecr.$REGION.amazonaws.com/$ECR_REPOSITORY"
  datos=$(stack_query "$ECS_STACK" "Stacks[0].[StackStatus,
    Outputs[?OutputKey=='BackupTaskDefinitionArn'].OutputValue | [0],
    Outputs[?OutputKey=='ControlRecoveryTaskDefinitionArn'].OutputValue | [0],
    Outputs[?OutputKey=='MigrationTaskDefinitionArn'].OutputValue | [0],
    Outputs[?OutputKey=='RestoreTaskDefinitionArn'].OutputValue | [0]]") \
    || die 'No se pudo leer la versión de mantenimiento.'
  read -r estado respaldo control migracion restauracion <<< "$datos"
  [[ $estado == UPDATE_COMPLETE || $estado == CREATE_COMPLETE ]] || die 'La pila de mantenimiento no está estable.'
  local -a definiciones=()
  for tarea in "$respaldo" "$control" "$migracion" "$restauracion"; do
    [[ $tarea == "arn:aws:ecs:$REGION:$TARGET_ACCOUNT_ID:task-definition/"*:* ]] || die 'Falta una definición de mantenimiento.'
    datos=$(aws ecs describe-task-definition --task-definition "$tarea" \
      --query "taskDefinition.{estado:status,apps:containerDefinitions[].{nombre:name,imagen:image,piloto:environment[?name=='RESTORE_PILOT_SLUG']}}" \
      --output json) || die 'No se pudo consultar el mantenimiento desplegado.'
    definiciones+=("$datos")
  done
  seleccion=$(node -e '
    const [repo, ...entradas] = process.argv.slice(1);
    const tareas = entradas.map(d => JSON.parse(d));
    if (tareas.some(t => t.estado !== "ACTIVE" || t.apps.length !== 1 || t.apps[0].nombre !== "App")) process.exit(1);
    const apps = tareas.map(t => t.apps[0]);
    const imagen = apps[0].imagen;
    if (apps.some(a => a.imagen !== imagen)) process.exit(1);
    const alias = apps.map(a => a.piloto ?? []);
    if (imagen === repo + ":restore-3.13.3-r2" && alias.every(a => !a.length)) {
      console.log("restore-3.13.3-r2 actual");
    } else if (imagen === repo + ":restore-3.13.3-r5" && alias.slice(0,3).every(a => !a.length) && alias[3].length === 1) {
      const piloto = require("./scripts/lib/pareja-recuperacion").validarPiloto(alias[3][0].value);
      console.log("restore-3.13.3-r5 piloto", piloto);
    } else process.exit(1);
  ' "$repo" "${definiciones[@]}") || die 'Las cuatro tareas de mantenimiento no forman una revisión admitida.'
  read -r etiqueta pareja piloto <<< "$seleccion"
  [[ ${RECOVERY_IMAGE_TAG:-$etiqueta} == "$etiqueta" && ${RESTORE_PAIR:-$pareja} == "$pareja" &&
     ${RESTORE_PILOT_SLUG-$piloto} == "$piloto" ]] || die 'La web debe conservar el mantenimiento desplegado.'
  RECOVERY_IMAGE_TAG=$etiqueta
  RESTORE_PAIR=$pareja
  if [[ $pareja == piloto ]]; then RESTORE_PILOT_SLUG=$piloto; fi
}

# Solo lectura en AWS. Comparar exactamente la plantilla que pasó la síntesis.
comparar_candidata() (
  set -euo pipefail
  umask 077
  local alb_mode=disabled AWS_DEV_ALB_MODE=disabled
  local ENTRADA_TAG=$CANDIDATA_ENTRADA
  local tunel prefijo salida
  local -a cdk_args
  require_commands aws node npx docker curl git sha256sum mktemp
  reject_exported_credentials
  docker info >/dev/null
  verify_target_account
  [[ v$(package_version) == "$CANDIDATA_WEB" ]] || die 'La versión no coincide con la candidata.'
  verificar_candidata
  verificar_imagenes_remotas
  conservar_mantenimiento
  prefijo=$(stack_query "$ECS_STACK" "Stacks[0].Parameters[?ParameterKey=='TenantSecretPrefix'].ParameterValue | [0]")
  [[ $prefijo == "$TENANT_SECRET_PREFIX" ]] || die 'El prefijo desplegado difiere del previsto.'
  tunel=$(cloudflared_secret_arn)
  [[ -n $tunel ]] || die 'La candidata requiere el túnel existente.'
  cdk_context "$CANDIDATA_WEB" "$tunel"
  cdk_args+=(-c disableDevAlb=true)
  salida=$(mktemp -d "${TMPDIR:-/tmp}/programa-cajas-cdk.XXXXXXXX")
  printf 'Directorio privado de la comparación: %s\n' "$salida"
  npx --no-install cdk synth "$ECS_STACK" --exclusively --strict "${cdk_args[@]}" \
    --output "$salida" --no-lookups --quiet
  sha256sum -- "$salida/$ECS_STACK.template.json"
  npx --no-install cdk diff "$ECS_STACK" --exclusively --method=template --app "$salida"
)

# Leer solo las etiquetas de versión. Una rotación exige comprobar el rol de nuevo.
verificar_version_pos() {
  local cantidad
  cantidad=$(aws secretsmanager describe-secret --secret-id "$APP_SECRET_NAME" --region "$REGION" \
    --query "length(values(VersionIdsToStages)[?contains(@, 'AWSCURRENT') && contains(@, 'POS_VERIFICADO')])" \
    --output text) || die 'No se pudo confirmar la versión del secreto de aplicación.'
  [[ $cantidad == 1 ]] || die 'Falta validar la conexión limitada del POS para la versión actual.'
}

up() {
  local version tag alb_ip host cluster service alb_dns task_definition desired running tunnel_secret_arn
  local alb_mode=${AWS_DEV_ALB_MODE:-auto} deployed_alb result
  local ENTRADA_TAG=$ENTRADA_TAG RECOVERY_IMAGE_TAG=${RECOVERY_IMAGE_TAG:-}
  local -a cdk_args
  [[ $# == 0 || ( $# == 2 && $1 == --version ) ]] || die "Uso: up [--version X.Y.Z]"
  require_commands aws node npx docker curl
  version=$(package_version) || exit 1
  if [[ $# == 2 ]]; then version=$2; fi
  [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "La versión debe tener el formato X.Y.Z."
  tag="v$version"
  # La ruta genérica usaría la entrada de la separación inicial.
  [[ $tag != v3.14.0 ]] || die 'Para v3.14.0 usa la revisión de fuentes y el comprobante de su propia pareja.'

  aws sts get-caller-identity >/dev/null || die "No se pudieron verificar las credenciales de AWS."
  docker info >/dev/null 2>&1 || die "Docker no responde en WSL."
  tunnel_secret_arn=$(cloudflared_secret_arn) || exit 1
  case "$alb_mode" in
    auto)
      if deployed_alb=$(stack_query "$ECS_STACK" "Stacks[0].Outputs[?OutputKey=='AlbDnsName'].OutputValue | [0]"); then
        if [[ -n $deployed_alb && $deployed_alb != None ]]; then
          alb_mode=enabled
        else
          alb_mode=disabled
        fi
      else
        result=$?
        [[ $result == 1 ]] || exit "$result"
        alb_mode=enabled
        if [[ -n $tunnel_secret_arn ]]; then alb_mode=disabled; fi
      fi ;;
    enabled|disabled) ;;
    *) die "AWS_DEV_ALB_MODE debe ser auto, enabled o disabled." ;;
  esac
  if [[ $alb_mode == disabled && -z $tunnel_secret_arn ]]; then
    die "El despliegue sin ALB requiere el secreto del túnel de Cloudflare."
  fi
  [[ -n $tunnel_secret_arn ]] || require_commands getent awk sort
  if [[ $tag == "$CANDIDATA_WEB" ]]; then
    [[ $alb_mode == disabled && -n $tunnel_secret_arn ]] \
      || die 'La candidata requiere la demo separada y el túnel sin ALB.'
    conservar_mantenimiento
    ENTRADA_TAG=$CANDIDATA_ENTRADA
    verificar_candidata
    verificar_imagenes_remotas
  fi
  cdk_context "$tag" "$tunnel_secret_arn"
  if [[ $alb_mode == disabled ]]; then cdk_args+=(-c disableDevAlb=true); fi
  verificar_version_pos
  wait_for_rds
  if [[ $tag != "$CANDIDATA_WEB" ]]; then ensure_image "$tag"; fi
  npx cdk deploy "$ECS_STACK" "${cdk_args[@]}" \
    --parameters "$ECS_STACK:TenantSecretPrefix=$TENANT_SECRET_PREFIX" \
    --exclusively \
    --require-approval never \
    || die "Falló el despliegue de $ECS_STACK."

  ecs_outputs || die "No se encontraron los outputs de $ECS_STACK tras el despliegue."
  service_details
  if [[ $desired == 0 ]]; then
    aws ecs update-service --cluster "$cluster" --service "$service" --desired-count 1 >/dev/null \
      || die "No se pudo reanudar el servicio ECS."
    aws ecs wait services-stable --cluster "$cluster" --services "$service" \
      || die "El servicio ECS no se estabilizó tras reanudarse."
  fi
  if [[ -n $tunnel_secret_arn ]]; then
    printf 'URL de prueba: https://%s.%s\n' "$DEFAULT_TENANT" "$PUBLIC_DOMAIN"
    return
  fi

  host="$DEFAULT_TENANT.$TENANT_HOST_SUFFIX"
  printf 'URL de prueba: http://%s\n' "$host"
  alb_ip=$(getent ahostsv4 "$alb_dns" | awk '{print $1}' | sort -u | awk 'NR == 1 {print}') \
    || die "No se pudo resolver la IPv4 del ALB $alb_dns."
  [[ -n $alb_ip ]] || die "El ALB $alb_dns no tiene una IPv4 resoluble."
  printf 'Pega este comando en PowerShell como administrador:\n'
  printf '$ruta = "$env:SystemRoot\\System32\\drivers\\etc\\hosts"; $lineas = @(Get-Content -LiteralPath $ruta -ErrorAction Stop | Where-Object { $_ -notmatch [regex]::Escape("%s") }); Set-Content -LiteralPath $ruta -Value ($lineas + "%s %s") -Encoding ascii -ErrorAction Stop\n' \
    "$TENANT_HOST_SUFFIX" "$alb_ip" "$host"
}

down() {
  local version state result
  local -a cdk_args destroy_args=(--exclusively)
  [[ $# == 0 || ( $# == 1 && $1 == --yes ) ]] || die "Uso: down [--yes]"
  require_commands aws node npx curl
  if [[ $# == 1 ]]; then destroy_args+=(--force); fi
  version=$(package_version) || exit 1
  cdk_context "v$version"
  npx cdk destroy "$ECS_STACK" "${cdk_args[@]}" "${destroy_args[@]}" \
    || die "Falló la eliminación de $ECS_STACK."
  if stack_query "$ECS_STACK" 'Stacks[0].StackStatus' >/dev/null; then
    die "El stack $ECS_STACK sigue presente. RDS conserva su estado."
  else
    result=$?
    [[ $result == 1 ]] || exit "$result"
  fi

  state=$(rds_status) || exit 1
  if [[ $state == available ]]; then
    aws rds stop-db-instance --db-instance-identifier "$DB_ID" >/dev/null \
      || die "No se pudo detener RDS."
    printf 'Se solicitó detener RDS.\n'
  else
    printf 'Estado de RDS: %s.\n' "$state"
  fi
  printf 'RDS se enciende sola después de 7 días detenida.\n'
}

status() {
  local version state cluster service alb_dns task_definition desired running task_settings image pool_max cpu memory tag group cidr rules
  [[ $# == 0 ]] || die "Uso: status"
  require_commands aws node curl
  version=$(package_version) || exit 1
  state=$(rds_status) || exit 1
  printf 'Versión local: %s\nRDS: %s\n' "$version" "$state"
  if ! ecs_outputs; then
    printf 'Imagen: stack no desplegado\nTareas deseadas/en ejecución: —\nDNS del ALB: —\n'
    return
  fi
  service_details
  task_settings=$(aws ecs describe-task-definition --task-definition "$task_definition" \
    --query "taskDefinition.[cpu, memory, (containerDefinitions[?name=='App'].image | [0]), (containerDefinitions[?name=='App'].environment[] | [?name=='PG_POOL_MAX'].value | [0])]" --output text) \
    || die "No se pudo consultar la imagen de la definición de tarea."
  read -r cpu memory image pool_max <<< "$task_settings"
  [[ -n $image && $image != None ]] || die "La definición de tarea no tiene imagen para el contenedor App."
  if [[ $pool_max == None ]]; then pool_max=; fi
  tag=${image##*:}
  printf 'Imagen: %s\nTareas deseadas/en ejecución: %s/%s\nDNS del ALB: %s\n' "$tag" "$desired" "$running" "${alb_dns:-—}"
  printf 'PG_POOL_MAX en la definición de tarea: %s\n' "${pool_max:-no configurado}"
  printf 'Tamaño de la tarea web: %s unidades de CPU, %s MiB\n' "$cpu" "$memory"
  if [[ $tag != "v$version" ]]; then
    printf 'Aviso: la versión local difiere de la imagen desplegada.\n'
  fi
  [[ -n $alb_dns ]] || return 0
  group=$(network_output LoadBalancerSecurityGroupId) || exit 1
  cidr=$(public_cidr) || exit 1
  rules=$(aws ec2 describe-security-groups --group-ids "$group" \
    --query "SecurityGroups[0].IpPermissions[?IpProtocol=='tcp' && FromPort<=\`80\` && ToPort>=\`80\`].IpRanges[].CidrIp" \
    --output json) || die "No se pudo consultar la regla TCP 80 del ALB."
  if ! node -e '
    const { BlockList } = require("node:net");
    const allowed = new BlockList();
    for (const rule of JSON.parse(process.argv[2]) ?? []) {
      const [address, prefix] = rule.split("/");
      allowed.addSubnet(address, Number(prefix));
    }
    process.exit(allowed.check(process.argv[1]) ? 0 : 1);
  ' "${cidr%/*}" "$rules"; then
    printf 'Aviso: la IP pública actual (%s) no está autorizada en TCP 80 del ALB.\n' "${cidr%/*}"
  fi
}

redact_logs() {
  sed -E \
    -e 's#(postgres(ql)?|mysql|mongodb(\+srv)?|rediss?)://[^[:space:]"<>]+#[URL de conexión oculta]#gi' \
    -e 's#([[:alpha:]][[:alnum:]+.-]*://)[^[:space:]/"<>]+@#\1[credenciales ocultas]@#gi' \
    -e 's#("(password|[[:alnum:]_]*_(PASSWORD|SECRET|KEY|DATABASE_URL))"[[:space:]]*:[[:space:]]*")([^"\\]|\\.)*"#\1[oculto]"#gi' \
    -e 's#(^|[[:space:]])([[:alnum:]_]*_(PASSWORD|SECRET|KEY|DATABASE_URL)|password)=("[^"]*"|[^[:space:]]+)#\1\2=[oculto]#gi'
}

logs() {
  local minutes=${1-15}
  [[ $# -le 1 && $minutes =~ ^[1-9][0-9]*$ ]] || die "Uso: logs [minutos como entero positivo]"
  require_commands aws sed
  aws logs tail "$LOG_GROUP" --since "${minutes}m" | redact_logs \
    || die "No se pudieron leer los logs de $LOG_GROUP."
}

run_ecs_task() (
  local operacion=$1 output=
  shift
  local cluster service alb_dns task_definition desired running vpc group subnets overrides task_arn task_id exit_code log_status=0
  local -a subnet_ids
  require_commands aws node mktemp sed
  ecs_outputs || die "El stack $ECS_STACK no está desplegado."
  case "$operacion" in
    backup) output=BackupTaskDefinitionArn ;;
    control) output=ControlRecoveryTaskDefinitionArn ;;
    restore) output=RestoreTaskDefinitionArn ;;
    migration) output=MigrationTaskDefinitionArn ;;
    *) service_details ;;
  esac
  if [[ -n $output ]]; then
    task_definition=$(stack_query "$ECS_STACK" "Stacks[0].Outputs[?OutputKey=='$output'].OutputValue | [0]") \
      || die "No se pudo comprobar la definición ECS de $operacion."
    [[ $task_definition == arn:*:ecs:us-east-2:*:task-definition/* ]] \
      || die "Despliega la revisión de ECS que declara la tarea de $operacion."
  fi
  if [[ $operacion == restore ]]; then
    local asignado
    asignado=$(aws ecs describe-task-definition --task-definition "$task_definition" \
      --query "taskDefinition.containerDefinitions[?name=='App'].environment[] | [?name=='RESTORE_PILOT_SLUG'].value" \
      --output text) || die "No se pudo verificar la pareja de recuperación."
    [[ $asignado == "${RESTORE_PILOT_SLUG-}" ]] || die "La tarea de restauración corresponde a otra pareja."
  fi
  vpc=$(network_output VpcId) || exit 1
  group=$(network_output ApplicationSecurityGroupId) || exit 1
  subnets=$(aws ec2 describe-subnets --filters "Name=vpc-id,Values=$vpc" \
    'Name=tag:aws-cdk:subnet-type,Values=Public' --query 'Subnets[].SubnetId' --output text) \
    || die "No se pudieron consultar las subredes públicas."
  read -r -a subnet_ids <<< "${subnets//$'\n'/ }"
  [[ ${#subnet_ids[@]} -gt 0 && ${subnet_ids[0]} != None ]] || die "No se encontraron subredes públicas en la VPC."
  subnets=$(IFS=,; printf '%s' "${subnet_ids[*]}")

  overrides=$(mktemp) || die "No se pudo crear el archivo temporal para ECS."
  trap 'rm -f -- "$overrides"' EXIT
  node -e '
    process.stdout.write(JSON.stringify({
      containerOverrides: [{ name: "App", command: process.argv.slice(1) }]
    }));
  ' -- "$@" > "$overrides" || die "No se pudo generar el override de la tarea."
  task_arn=$(aws ecs run-task --cluster "$cluster" --task-definition "$task_definition" \
    --launch-type FARGATE \
    --network-configuration "awsvpcConfiguration={subnets=[$subnets],securityGroups=[$group],assignPublicIp=ENABLED}" \
    --overrides "file://$overrides" --query 'tasks[0].taskArn' --output text) \
    || die "No se pudo lanzar la tarea de $operacion."
  [[ $task_arn == arn:* ]] || die "ECS no devolvió una tarea de $operacion."
  task_id=${task_arn##*/}
  printf 'Tarea ECS %s: %s\n' "$operacion" "$task_id"
  aws ecs wait tasks-stopped --cluster "$cluster" --tasks "$task_arn" \
    || die "No se pudo confirmar que terminó la tarea $task_id."
  sleep 8
  exit_code=$(aws ecs describe-tasks --cluster "$cluster" --tasks "$task_arn" \
    --query "tasks[0].containers[?name=='App'].exitCode | [0]" --output text) \
    || die "No se pudo consultar el código de salida del contenedor App."
  if [[ $exit_code =~ ^[0-9]+$ ]]; then
    printf 'Código de salida de App: %s\n' "$exit_code"
  else
    printf 'Código de salida de App: no disponible\n'
  fi
  aws logs get-log-events --log-group-name "$LOG_GROUP" --log-stream-name "app/App/$task_id" \
    --start-from-head --query 'events[].message' --output text | redact_logs || log_status=$?
  [[ $exit_code =~ ^[0-9]+$ ]] || die "La tarea terminó sin un código de salida de App."
  [[ $exit_code == 0 ]] || exit "$exit_code"
  [[ $log_status == 0 ]] || die "La tarea de $operacion terminó correctamente, pero no se pudo leer su log."
)

bootstrap() {
  local slug=${1-$DEFAULT_TENANT} name=${2-${1-$DEFAULT_TENANT}}
  [[ $# -le 2 && -n $slug && -n $name ]] || die "Uso: bootstrap [slug] [nombre]"
  # Comprobar también antes de lanzar una tarea con una imagen anterior.
  require_commands node
  node -e '
    const { validarSlugAlta } = require("./server/tenancy/tenant-registry");
    try { validarSlugAlta(process.argv[1], process.argv[2]); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  ' -- "$slug" "$PUBLIC_DOMAIN" || die "Se canceló el alta antes de iniciar la tarea."
  run_ecs_task bootstrap node scripts/bootstrap-tenant.js "$slug" "$name"
}

migrate_tenant() {
  local slug=${1---all} cutoff
  [[ $# -le 1 && ( $slug == --all || $slug =~ ^[a-z0-9][a-z0-9-]{0,62}$ ) ]] \
    || die "Uso: migrate [slug|--all]"
  cutoff=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  backup --all || die "No se completaron todos los respaldos; migración cancelada."
  run_ecs_task migration node scripts/migrate-registered-tenants.js "$slug" "$cutoff"
}

backup() {
  local slug=${1-$DEFAULT_TENANT}
  [[ $# -le 1 && ( $slug == --all || $slug =~ ^[a-z0-9][a-z0-9-]{0,62}$ ) ]] || die "Uso: backup [slug|--all]"
  backup_preflight
  run_ecs_task backup node scripts/backup-postgres.js "$slug"
}

backup_preflight() {
  require_commands aws docker
  docker info >/dev/null 2>&1 || die "Docker no responde en WSL."
  aws sts get-caller-identity --region "$REGION" >/dev/null || die "No se pudo verificar la identidad de AWS."
}

backup_storage() {
  local operacion=${1-} consulta
  local -a args=(--app 'node infra/bin/backup.js' --no-version-reporting -c "backupBucketName=$BACKUP_BUCKET")
  [[ $# == 1 ]] || die "Uso: backup-storage status|diff|adopt|deploy"
  backup_preflight
  case "$operacion" in
    status)
      for consulta in get-bucket-location get-public-access-block get-bucket-policy-status \
        get-bucket-policy get-bucket-ownership-controls get-bucket-versioning get-bucket-encryption \
        get-bucket-lifecycle-configuration; do
        printf '%s\n' "$consulta"
        aws s3api "$consulta" --bucket "$BACKUP_BUCKET" --expected-bucket-owner "${BACKUP_BUCKET##*-}" || return 1
      done
      ;;
    diff|adopt|deploy)
      require_commands node npx
      case "$operacion" in
        diff) npx --no-install cdk diff "$BACKUP_STACK" "${args[@]}" --no-change-set ;;
        adopt) npx --no-install cdk import "$BACKUP_STACK" "${args[@]}" -c backupImportBaseline=true ;;
        deploy) npx --no-install cdk deploy "$BACKUP_STACK" "${args[@]}" ;;
      esac
      ;;
    *) die "Uso: backup-storage status|diff|adopt|deploy" ;;
  esac
}

backup_audit() {
  local operacion=${1-}
  local -a args=(--app 'node infra/bin/backup-audit.js' --no-version-reporting)
  [[ $# == 1 ]] || die "Uso: backup-audit status|synth|diff"
  require_commands node npx
  case "$operacion" in
    synth)
      npx --no-install cdk synth "$BACKUP_AUDIT_STACK" "${args[@]}" ;;
    status)
      backup_preflight
      aws cloudtrail describe-trails --trail-name-list "$BACKUP_AUDIT_TRAIL" --region "$REGION" \
        --query 'trailList[].[Name,HomeRegion,IsMultiRegionTrail,S3BucketName]' --output table
      aws cloudtrail get-event-selectors --trail-name "$BACKUP_AUDIT_TRAIL" --region "$REGION" ;;
    diff)
      backup_preflight
      npx --no-install cdk diff "$BACKUP_AUDIT_STACK" "${args[@]}" --no-change-set ;;
    *) die "Uso: backup-audit status|synth|diff" ;;
  esac
}

control_recovery() {
  local accion=$1
  shift
  case "$accion" in
    backup) [[ $# == 1 && $1 == --apply ]] || die 'Uso: backup-control --apply' ;;
    restore)
      [[ $# == 3 && $1 =~ ^control_plane/control-[0-9]{8}T[0-9]{9}Z-[a-f0-9-]{36}\.dump$ &&
        $2 =~ ^[a-zA-Z0-9_./+=~-]{1,1024}$ && $2 != null && $3 == --apply ]] \
        || die 'Uso: restore-control <clave de control> <VersionId> --apply' ;;
    *) die 'Operación de control desconocida.' ;;
  esac
  backup_preflight
  run_ecs_task control node scripts/control-recovery.js "$accion" "$@"
}

backup_restore() {
  require_commands node
  if [[ ${RESTORE_PAIR:-actual} == piloto ]]; then
    [[ -n ${RESTORE_PILOT_SLUG-} ]] || die "Falta el alias del piloto."
  elif [[ -v RESTORE_PILOT_SLUG ]]; then
    die "El alias requiere RESTORE_PAIR=piloto."
  fi
  # Comparte versiones y pares permitidos con la tarea, sin arrancar la CLI ni abrir conexiones.
  node -e '
    const { validarArgumentos } = require("./scripts/restore-postgres");
    try { validarArgumentos(process.argv.slice(1)); }
    catch { process.exitCode = 1; }
  ' -- "$@" || die "Uso: backup-restore <clave> <VersionId> v9|v10|v29|v30 [--probe <slug>] --apply"
  backup_preflight
  run_ecs_task restore node scripts/restore-postgres.js "$@"
}

provision_base() {
  local cidr
  [[ $# == 0 ]] || die "Uso: provision-base"
  require_commands aws node npx curl
  verify_target_account
  cidr=$(public_cidr) || exit 1
  npx --no-install cdk bootstrap "aws://${TARGET_ACCOUNT_ID}/${REGION}" \
    -c includeEcs=false -c "allowedCidr=$cidr" \
    || die "No se pudo preparar CDK en la cuenta de destino."
  npx --no-install cdk synth "$NETWORK_STACK" ProgramaCajasDatabaseDev \
    --app 'node infra/bin/app.js' -c includeEcs=false -c "allowedCidr=$cidr" \
    || die "Falló la síntesis de red y RDS."
  npx --no-install cdk diff "$NETWORK_STACK" ProgramaCajasDatabaseDev \
    --app 'node infra/bin/app.js' -c includeEcs=false -c "allowedCidr=$cidr" \
    || die "No se pudo revisar el diff de red y RDS."
  npx --no-install cdk deploy "$NETWORK_STACK" ProgramaCajasDatabaseDev \
    --app 'node infra/bin/app.js' -c includeEcs=false -c "allowedCidr=$cidr" \
    --require-approval never \
    || die "No se pudo desplegar la red y RDS en la cuenta de destino."
}

help() {
  printf 'candidate test            Valida las imágenes de marca en Git y prueba la web %s y su entrada local sin publicar.\n' "$CANDIDATA_WEB"
  cat <<'EOF'
candidate diff            Compara la candidata publicada con la pila ECS sin desplegar.
panel plan-pos            Muestra el plan del rol de cajas sin conectarse a PostgreSQL.
panel test                Empaqueta y prueba la sonda aislada sin publicar ni activar el panel.
panel origen              Prueba D03 con TLS 1.2 y 1.3 permitidos y conector simulado, sin Docker ni red exterior.
panel paquete             Ensaya el control y la identidad temporales en Docker aislado. No publica.
panel plan                Comprueba imagen local y disponibilidad en ECR sin publicar.
panel retirada            Comprueba la etiqueta remota de la sonda sin eliminar nada.
panel plan-identidad      Comprueba la imagen ensayada de identidad y su disponibilidad en ECR.
panel retirada-identidad  Comprueba la imagen de identidad en ECR sin borrar nada.
panel tarea-identidad     Revisa localmente la plantilla de identidad y simula la publicación.
panel tarea-ventana       Verifica en local la tarea persistente, sus plazos y su parada de respaldo.
panel persistente         Prueba arranque y cierre con un control ficticio aislado. Sin nube.
panel ventana             Prueba dos aperturas con Next, Nginx y Chromium en memoria. Sin nube.
panel imagen-ventana      Construye la imagen privada local y comprueba el rechazo sin configuración.
panel recuperabilidad     Lee la antigüedad del punto recuperable de RDS en Ohio. No abre el panel.
panel jornada AAAA-MM-DD  Registra una jornada de La Paz con lecturas de RDS, sin crear respaldos.
                          No combinar con reservas del conector ni --intervalo. Ver docs/AWS-DEV.md.
demo test-split|split     Ensaya y despliega la demo independiente en ECS.
demo on|off|state         Controla solo la demo independiente.
demo test|verify|up|status|down  Operaciones del antiguo stack EC2. Ver docs/AWS-DEV.md.
up [--version X.Y.Z]       Enciende RDS y despliega la aplicación.
down [--yes]              Elimina el stack ECS y detiene RDS.
status                    Muestra la versión, RDS, ECS y el ALB.
logs [minutos]            Muestra los logs recientes (15 minutos por defecto).
bootstrap [slug] [nombre] Crea un tenant mediante una tarea puntual de ECS.
migrate [slug|--all]       Ejecuta backup --all y aplica el esquema a un negocio o a todos.
backup [slug|--all]       Respalda uno o todos los tenants en S3 mediante ECS.
                          Con --all se omiten los negocios archivados cuya base ya no existe.
                          Esta tarea puntual no inicia la vigilancia de 15 minutos.
recovery diff|plan        Compara o prepara un cambio de mantenimiento sin ejecutarlo.
vigilancia plantilla      Emite el JSON local de D08 para Ohio. No crea recursos ni inicia copias.
vigilancia avisos         Emite el JSON del canal privado de alertas de D08 sin desplegarlo.
vigilancia jornada FECHA  Genera la plantilla de una jornada de RDS en Ohio sin desplegarla.
backup-control --apply   Guarda una versión del registro central con permisos propios.
restore-control <clave> <VersionId> --apply   Verifica el control en una base aislada.
backup-storage <acción>  Consulta, compara, adopta o despliega el stack S3 (status|diff|adopt|deploy).
backup-audit <acción>    Sintetiza o revisa el trail de backups sin desplegar (synth|status|diff).
backup-restore <clave> <VersionId> v9|v10|v29|v30 [--probe <slug>] --apply   Ensaya la restauración aislada mediante ECS.
provision-base             Prepara CDK y crea la red y RDS en la cuenta de destino.
help                      Muestra esta ayuda.
EOF
}

command_name=${1-help}
source deploy/demo/separada.sh
source deploy/lib/candidata.sh
if [[ $# -gt 0 ]]; then shift; fi
case "$command_name" in
  help) help "$@" ;;
  vigilancia)
    if [[ $# == 2 && $1 == jornada ]]; then
      require_commands node
      exec node deploy/continuidad/jornada-rds.cjs plantilla "$2" "$TARGET_ACCOUNT_ID"
    fi
    [[ $# == 1 && ( $1 == plantilla || $1 == avisos ) ]] || die "Uso: vigilancia plantilla|avisos|jornada FECHA"
    require_commands node
    if [[ $1 == avisos ]]; then exec node deploy/continuidad/avisos-d08.cjs "$TARGET_ACCOUNT_ID"; fi
    exec node deploy/continuidad/vigilancia-d08.cjs "$TARGET_ACCOUNT_ID"
    ;;
  panel)
    if [[ ${1-} == jornada ]]; then
      [[ $# == 2 ]] || die "Uso: panel jornada AAAA-MM-DD"
      require_commands node flock
      # El bloqueo se libera al terminar el proceso, incluso si se interrumpe la jornada.
      exec 9<deploy/panel/medir-jornada.cjs
      flock -n 9 || die "Ya hay una medición de jornada o el bloqueo no está disponible."
      exec node deploy/panel/medir-jornada.cjs "$2"
    fi
    [[ $# == 1 ]] || die "Indica una sola orden de panel."
    case "$1" in
      plan-pos) exec node deploy/panel/rol-pos.cjs --plan ;;
      tarea-ventana)
        require_commands node
        exec node --test --test-concurrency=1 tests/entrada-panel/tarea-ventana.test.cjs
        ;;
      persistente|ventana)
        require_commands bwrap pg_config openssl node git tar
        exec bash deploy/panel/probar-persistente.sh "$1"
        ;;
      test|plan|retirada|origen|paquete|plan-identidad|retirada-identidad|tarea-identidad|imagen-ventana|recuperabilidad) ;;
      *) die "Uso: panel plan-pos|test|plan|retirada|origen|paquete|plan-identidad|retirada-identidad|tarea-identidad|tarea-ventana|persistente|ventana|imagen-ventana|recuperabilidad" ;;
    esac
    if [[ $1 == tarea-identidad ]]; then
      require_commands node
      exec node --test --test-concurrency=1 tests/entrada-panel/{publicacion,tarea-identidad}.test.cjs
    fi
    if [[ $1 == origen ]]; then
      require_commands nginx openssl node
      exec node --test --test-concurrency=1 tests/entrada-panel/*.test.cjs tests/unit/host-plataforma.test.js tests/unit/sesion-plataforma.test.js
    fi
    require_commands aws docker
    reject_exported_credentials
    docker info >/dev/null
    verify_target_account
    if [[ $1 == recuperabilidad ]]; then
      require_commands node
      aws rds describe-db-instances --profile "$AWS_PROFILE" --region "$REGION" \
        --db-instance-identifier "$DB_ID" --no-paginate --output json \
        --query 'DBInstances[].{id:DBInstanceIdentifier,estado:DBInstanceStatus,dias:BackupRetentionPeriod,punto:LatestRestorableTime}' |
        node deploy/panel/recuperabilidad.cjs
    elif [[ $1 == imagen-ventana ]]; then
      require_commands tar sha256sum
      bash deploy/panel/imagen-ventana.sh
    elif [[ $1 == paquete ]]; then
      require_commands git tar sha256sum openssl
      source deploy/panel/paquete.sh
      ensayar_paquete_panel
    elif [[ $1 == test ]]; then
      require_commands git tar sha256sum mktemp
      verificar_candidata
      source deploy/panel/ensayar.sh
      ensayar_entrada_panel
    else
      AWS_CLI=aws
      source deploy/panel/publicacion.sh
      case "$1" in
        plan|retirada) seleccionar_imagen_panel "$SONDA_TAG" ;;
        plan-identidad|retirada-identidad) seleccionar_imagen_panel "$IDENTIDAD_TAG" ;;
      esac
      if [[ $1 == plan || $1 == plan-identidad ]]; then
        plan_publicacion_panel
      else
        comprobar_repositorio_panel
        comprobar_imagen_panel_remota
        printf 'Solo lectura. Antes de retirar, comprobar usos en ECS y obtener autorización.\n'
      fi
    fi
    ;;
  candidate)
    [[ $# == 1 && ( $1 == test || $1 == diff ) ]] || die "Uso: candidate test|diff"
    if [[ $1 == diff ]]; then
      comparar_candidata
      exit 0
    fi
    require_commands aws docker node git tar sha256sum openssl
    reject_exported_credentials
    docker info >/dev/null
    verify_target_account
    ensayar_candidata
    verificar_candidata
    printf '%s\n' 'Comprobante de la candidata verificado.'
    ;;
  demo)
    [[ $# == 1 ]] || die "Indica test, verify, up, status, down, test-split, split, state, on u off."
    require_commands docker node
    docker info >/dev/null
    if [[ $1 != test && $1 != test-split ]]; then
      require_commands aws
      reject_exported_credentials
      verify_target_account
      printf 'Destino verificado: arn:aws:iam::%s:user/jairo-admin (%s)\n' "$TARGET_ACCOUNT_ID" "$REGION"
    fi
    source deploy/demo/operar.sh
    demo_aislada "$1"
    ;;
  up|down|status|logs|bootstrap|backup|migrate|recovery|backup-storage|backup-audit|backup-restore|backup-control|restore-control|provision-base)
    reject_exported_credentials
    verify_target_account
    case "$command_name" in
      provision-base) provision_base "$@" ;;
      migrate) migrate_tenant "$@" ;;
      backup-storage) backup_storage "$@" ;;
      backup-audit) backup_audit "$@" ;;
      backup-restore) backup_restore "$@" ;;
      backup-control) control_recovery backup "$@" ;;
      restore-control) control_recovery restore "$@" ;;
      *) "$command_name" "$@" ;;
    esac
    ;;
  *) die "Subcomando desconocido: $command_name. Usa help." ;;
esac
