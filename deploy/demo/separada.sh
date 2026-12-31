# La definición de ECS y los dos artefactos se publican con etiquetas inmutables.
DEMO_ECS_TAG=build-demo-ecs-split-1
ENTRADA_TAG=build-demo-entrada-split-1
NGINX_BASE=sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce

ensayar_separada() (
  set -euo pipefail
  mkdir -p scratch
  [[ $(docker image inspect programa-cajas:build-596e1d0-r3 --format '{{.Id}}') == "$DEMO_BASE" ]] || die 'Revisa la imagen web.'
  [[ $(docker image inspect postgres:16.13-alpine --format '{{.Id}}') == "$DEMO_PG" ]] || die 'Revisa la imagen de PostgreSQL.'
  [[ $(docker image inspect nginx:stable-alpine --format '{{.Id}}') == "$NGINX_BASE" ]] || die 'Revisa la imagen de Nginx.'
  local fuente etiqueta
  for fuente in Dockerfile Dockerfile.entrada; do
    etiqueta=$DEMO_ECS_TAG
    if [[ $fuente == Dockerfile.entrada ]]; then etiqueta=$ENTRADA_TAG; fi
    docker build --network none --pull=false --platform linux/amd64 --provenance=false \
      -t "programa-cajas:$etiqueta" -f "deploy/demo/$fuente" .
  done
  local entrada contenedor
  entrada=$(mktemp -d)
  contenedor="ensayo-ecs-$$"
  trap 'docker rm -fv "$contenedor-entrada" "$contenedor-web" "$contenedor" >/dev/null 2>&1 || true; rm -rf -- "$entrada"' EXIT
  mkdir -m 777 "$entrada/socket"
  sed -e 's/demo\.cajas\.internal:3200 resolve/127.0.0.1:3200/' -e '/listen 127.0.0.1:3000/a\        listen unix:/entrada/demo.sock;' deploy/demo/entrada.conf > "$entrada/nginx.conf"
  docker run -d --name "$contenedor" --init --network none --cap-drop ALL --memory 512m --memory-swap 512m --cpus 0.25 \
    -e MODO_DEMO=separada "programa-cajas:$DEMO_ECS_TAG"
  # El servidor de prueba devuelve el Host. No recibe datos ni secretos de los negocios.
  docker run -d --name "$contenedor-web" --network "container:$contenedor" --cap-drop ALL \
    programa-cajas:build-596e1d0-r3 node -e \
    "require('node:http').createServer((req,res)=>res.end(req.headers.host)).listen(3001,'127.0.0.1')"
  docker run -d --name "$contenedor-entrada" --network "container:$contenedor" --cap-drop ALL \
    -v "$entrada/socket:/entrada" -v "$entrada/nginx.conf:/etc/nginx/nginx.conf:ro" "programa-cajas:$ENTRADA_TAG"
  for intento in {1..120}; do
    if curl --unix-socket "$entrada/socket/demo.sock" -sf -H 'Host: demo.admicash.com' http://localhost/api/health | grep -q '"status":"ok"'; then break; fi
    sleep 1
  done
  for nombre in cafeteria tresaromas; do
    [[ $(curl -sf --unix-socket "$entrada/socket/demo.sock" -H "Host: $nombre.admicash.com" http://localhost/) == "$nombre.admicash.com" ]] || die 'Ruta del negocio incorrecta.'
  done
  export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$PWD/.playwright-browsers}"
  if ! node deploy/demo/verificar.cjs "$entrada/socket/demo.sock" separada; then
    docker logs --tail 14 "$contenedor"
    die "Falló la demostración separada."
  fi
  docker exec "$contenedor" cat /sys/fs/cgroup/memory.events
  docker exec "$contenedor" grep -qx 'oom_kill 0' /sys/fs/cgroup/memory.events || die 'Memoria insuficiente.'
  docker image inspect --format '{{.Id}}' "programa-cajas:$DEMO_ECS_TAG" "programa-cajas:$ENTRADA_TAG" > scratch/demo-split-ensayada.txt
)

publicar_separada() {
  local cluster service alb_dns task_definition desired running web tunnel
  local -a cdk_args digests
  local RECOVERY_IMAGE_TAG=restore-3.13.3-r2
  require_commands aws docker node npx curl
  [[ -s scratch/demo-split-ensayada.txt ]] || die "Ejecuta demo test-split antes de desplegar."
  mapfile -t digests <scratch/demo-split-ensayada.txt
  [[ ${#digests[@]} == 2 ]] || die 'Faltan las imágenes del ensayo.'
  ecs_outputs || die 'No se encontró el servicio compartido.'
  service_details
  web=$(aws ecs describe-task-definition --task-definition "$task_definition" \
    --query "taskDefinition.containerDefinitions[?name=='App'].image | [0]" --output text)
  [[ -z $alb_dns && $desired == 1 && $running == 1 && $web == "$TARGET_ACCOUNT_ID.dkr.ecr.$REGION.amazonaws.com/$ECR_REPOSITORY:build-596e1d0-r3" ]] \
    || die 'Cambió el despliegue web. Revisa la imagen, el túnel y el estado del servicio.'
  tunnel=$(cloudflared_secret_arn)
  [[ -n $tunnel ]] || die 'Se necesita el túnel del proyecto.'
  cdk_context build-596e1d0-r3 "$tunnel"
  cdk_args+=(-c disableDevAlb=true --exclusively)
  local etiqueta digest anterior i=0
  for etiqueta in "$DEMO_ECS_TAG" "$ENTRADA_TAG"; do
    digest=${digests[$i]}
    [[ $digest =~ ^sha256:[a-f0-9]{64}$ && $(docker image inspect "programa-cajas:$etiqueta" --format '{{.Id}}') == "$digest" ]] || die 'Imagen diferente a la ensayada.'
    anterior=$(aws ecr list-images --repository-name "$ECR_REPOSITORY" --query "imageIds[?imageTag=='$etiqueta'].imageDigest | [0]" --output text)
    if [[ $anterior == None ]]; then
      DEMO_DIGEST="$digest" bash deploy/push-ecr.sh "$etiqueta"
      anterior=$(aws ecr describe-images --repository-name "$ECR_REPOSITORY" --image-ids "imageTag=$etiqueta" \
        --query 'imageDetails[0].imageDigest' --output text)
    fi
    [[ $anterior == "$digest" ]] || die "ECR no tiene la imagen del ensayo."
    i=$((i+1))
  done
  local plan="demo-$(date -u +%Y%m%dT%H%M%SZ)"
  printf 'Plan de demo: %s\n' "$plan"
  npx --no-install cdk deploy "$ECS_STACK" "${cdk_args[@]}" --method=prepare-change-set \
    --require-approval never --change-set-name "$plan" \
    --parameters "$ECS_STACK:TenantSecretPrefix=$TENANT_SECRET_PREFIX"
  # Solo el servicio web existente, su definición y las altas de la demo.
  aws cloudformation describe-change-set --stack-name "$ECS_STACK" --change-set-name "$plan" \
    --query 'Changes[].ResourceChange' --output json | node -e '
      const cambios = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      const permitidos = new Set(["AWS::EC2::SecurityGroup", "AWS::EC2::SecurityGroupIngress",
        "AWS::ServiceDiscovery::PrivateDnsNamespace", "AWS::ServiceDiscovery::Service",
        "AWS::ECS::TaskDefinition", "AWS::ECS::Service", "AWS::IAM::Policy", "AWS::IAM::Role"]);
      let web = false, demo = false, tarea = false;
      for (const c of cambios) {
        const {Action:a, LogicalResourceId:id, ResourceType:tipo, Replacement:r} = c;
        console.log(a, id, tipo, r || "");
        if (a === "Modify" && id === "CDKMetadata" && tipo === "AWS::CDK::Metadata") continue;
        if (a === "Add" && id.startsWith("Demo") && permitidos.has(tipo)) {
          if (tipo === "AWS::ECS::Service") demo = true;
        } else if (a === "Modify" && id === "ServiceD69D759B" && r === "False") web = true;
        else if (a === "Modify" && id === "TaskDefinitionB36D86D9") tarea = true;
        else process.exitCode = 1;
      }
      if (!web || !tarea || !demo) process.exitCode = 1;
    ' || die 'Cambios inesperados. No se ejecutó el plan.'
  aws cloudformation execute-change-set --stack-name "$ECS_STACK" --change-set-name "$plan"
  aws cloudformation wait stack-update-complete --stack-name "$ECS_STACK"
  controlar_demo state
}

controlar_demo() {
  local cluster service alb_dns demo
  ecs_outputs || die 'Falta el stack de ECS.'
  demo=$(stack_query "$ECS_STACK" "Stacks[0].Outputs[?OutputKey=='DemoServiceName'].OutputValue | [0]")
  [[ $demo == ProgramaCajasEcsDev-DemoService* && $demo != "$service" ]] || die 'No se pudo identificar la demo independiente.'
  if [[ $1 == on || $1 == off ]]; then
    local cantidad=0
    if [[ $1 == on ]]; then cantidad=1; fi
    aws ecs update-service --cluster "$cluster" --service "$demo" --desired-count "$cantidad" >/dev/null
    aws ecs wait services-stable --cluster "$cluster" --services "$demo"
  fi
  aws ecs describe-services --cluster "$cluster" --services "$demo" "$service" \
    --query 'services[].[serviceName,desiredCount,runningCount,deployments[0].rolloutState]' --output table
}
