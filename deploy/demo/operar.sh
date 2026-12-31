# Se carga desde deploy/aws-dev.sh tras validar el entorno y, para AWS, el destino.
DEMO_TAG=build-demo-fb7d501-1
DEMO_STACK=ProgramaCajasDemo
DEMO_BASE=sha256:9a8ea21d7162eacb4e80352cbb71d03f7e933e5b5367466fdafdd6da6655d08c
DEMO_PG=sha256:4e6e670bb069649261c9c18031f0aded7bb249a5b6664ddec29c013a89310d50

demo_ensayo() (
  set -euo pipefail
  [[ $(docker image inspect programa-cajas:build-596e1d0-r3 --format '{{.Id}}') == "$DEMO_BASE" ]] || die 'Falta la compilación web esperada.'
  [[ $(docker image inspect postgres:16.13-alpine --format '{{.Id}}') == "$DEMO_PG" ]] || die 'Falta PostgreSQL 16.13 Alpine.'
  docker build --pull=false --network=none --platform=linux/amd64 --provenance=false \
    -t "programa-cajas:$DEMO_TAG" -f deploy/demo/Dockerfile .
  local entrada contenedor
  entrada=$(mktemp -d)
  chmod 777 "$entrada"
  contenedor="demo-local-$$"
  trap 'docker rm -f -v "$contenedor" >/dev/null 2>&1 || true; rm -rf -- "$entrada"' EXIT
  docker run -d --name "$contenedor" --init --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges --memory 1450m --memory-swap 1450m --pids-limit 300 \
    --tmpfs /app/.next/server/route-cache:rw,noexec,nosuid,size=16m,mode=1777 \
    --tmpfs /tmp:rw,noexec,nosuid,size=600m,mode=1777 --tmpfs /var/lib/postgresql/data:size=1m \
    --mount "type=bind,src=$entrada,dst=/entrada" -e PRUEBA_LOCAL=1 "programa-cajas:$DEMO_TAG"
  for intento in {1..70}; do
    [[ ! -S "$entrada/demo.sock" ]] || break
    [[ $(docker inspect -f '{{.State.Running}}' "$contenedor") == true ]] || break
    sleep 1
  done
  if [[ ! -S "$entrada/demo.sock" ]] || ! node deploy/demo/verificar.cjs "$entrada/demo.sock"; then
    docker logs --tail 20 "$contenedor"
    die 'Falló el ensayo de la demo.'
  fi
  docker image inspect "programa-cajas:$DEMO_TAG" --format '{{.Id}}' > scratch/demo-ensayada.txt
)

demo_publicar() {
  local digest publicado red subred prefijo estado rol
  [[ -f scratch/demo-ensayada.txt ]] || die "Ejecuta primero demo test."
  digest=$(cat scratch/demo-ensayada.txt)
  [[ $digest =~ ^sha256:[0-9a-f]{64}$ && $(docker image inspect "programa-cajas:$DEMO_TAG" --format '{{.Id}}') == "$digest" ]] \
    || die "Se requiere la misma imagen del ensayo."
  if stack_query "$DEMO_STACK" 'Stacks[0].StackStatus'; then
    die "El stack de demostración ya existe. No se reemplazará."
  else
    estado=$?
    [[ $estado == 1 ]] || die "No se pudo verificar el stack."
  fi
  red=$(network_output VpcId)
  # Usar el rol de ejecución de CloudFormation del proyecto también al resolver la AMI de SSM.
  rol=$(stack_query "$NETWORK_STACK" 'Stacks[0].RoleARN')
  [[ $rol == "arn:aws:iam::${TARGET_ACCOUNT_ID}:role/cdk-hnb659fds-cfn-exec-role-${TARGET_ACCOUNT_ID}-$REGION" ]] \
    || die "El rol de CloudFormation no coincide con el del proyecto."
  subred=$(aws ec2 describe-subnets --filters "Name=vpc-id,Values=$red" \
    'Name=tag:aws-cdk:subnet-type,Values=Public' --query 'sort_by(Subnets,&AvailabilityZone)[0].SubnetId' --output text)
  prefijo=$(aws ec2 describe-managed-prefix-lists \
    --filters 'Name=prefix-list-name,Values=com.amazonaws.global.cloudfront.origin-facing' \
    --query 'PrefixLists[0].PrefixListId' --output text)
  [[ $red == vpc-* && $subred == subnet-* && $prefijo == pl-* ]] || die "Falta la red de la demo."
  aws cloudformation validate-template --template-body file://deploy/demo/stack.yaml >/dev/null
  publicado=$(aws ecr list-images --repository-name "$ECR_REPOSITORY" \
    --query "imageIds[?imageTag=='$DEMO_TAG'].imageDigest | [0]" --output text)
  if [[ $publicado == None ]]; then
    DEMO_DIGEST="$digest" bash deploy/push-ecr.sh "$DEMO_TAG"
    publicado=$(aws ecr describe-images --repository-name "$ECR_REPOSITORY" --image-ids "imageTag=$DEMO_TAG" \
      --query 'imageDetails[0].imageDigest' --output text)
  fi
  [[ $publicado == "$digest" ]] || die "El digest de ECR difiere de la imagen probada."
  aws cloudformation create-stack --stack-name "$DEMO_STACK" --template-body file://deploy/demo/stack.yaml \
    --role-arn "$rol" --capabilities CAPABILITY_IAM --parameters "ParameterKey=Red,ParameterValue=$red" \
    "ParameterKey=Subred,ParameterValue=$subred" "ParameterKey=Prefijo,ParameterValue=$prefijo" \
    "ParameterKey=Imagen,ParameterValue=$digest"
  aws cloudformation wait stack-create-complete --stack-name "$DEMO_STACK"
  stack_query "$DEMO_STACK" 'Stacks[0].Outputs'
}

demo_aislada() {
  case "$1" in
    test-split) ensayar_separada ;;
    split) publicar_separada ;;
    state|on|off) controlar_demo "$1" ;;
    test) mkdir -p scratch; demo_ensayo ;;
    verify) return 0 ;;
    up) demo_publicar ;;
    status) stack_query "$DEMO_STACK" 'Stacks[0].[StackStatus,Outputs]' ;;
    down)
      local confirmacion
      read -rp "Para eliminar solo $DEMO_STACK escribe su nombre: " confirmacion
      [[ "$confirmacion" == "$DEMO_STACK" ]] || die "Cancelado."
      aws cloudformation delete-stack --stack-name "$DEMO_STACK"
      aws cloudformation wait stack-delete-complete --stack-name "$DEMO_STACK"
      ;;
    *) die 'Operación de demostración no disponible.' ;;
  esac
}
