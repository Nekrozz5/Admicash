# Cada pareja de manifiesto y fuentes corresponde a un ensayo independiente.
# Sustituir ambos valores juntos únicamente tras validar la nueva imagen.
readonly SONDA_ID=sha256:37b32d2a182f3815593cc6463ca78f4c53baef955536c8e9b7fa34f189f30aac
readonly SONDA_TAG="build-panel-sonda-${SONDA_ID:7:16}"

readonly IDENTIDAD_ID=sha256:6aac16650dd78525d7e5fa5514fc9b26073f3dcdb33168a8977ae70edee4afe4
readonly IDENTIDAD_TAG="build-panel-identidad-${IDENTIDAD_ID:7:16}"

# La orden selecciona un conjunto cerrado. No aceptar un ID del entorno.
seleccionar_imagen_panel() {
  case "$1" in
    "$SONDA_TAG")
      readonly PANEL_ID="$SONDA_ID"
      readonly PANEL_FUENTES=31fb126e4d59fccc9261b2c0c812fd0d8ac87e58008629229b6f6ba9da5cbac3
      declare -gra PANEL_ARCHIVOS=(deploy/panel/{Dockerfile,entrada.cjs,ensayar.sh} tests/entrada-panel/sonda.test.cjs)
      ;;
    "$IDENTIDAD_TAG")
      readonly PANEL_ID="$IDENTIDAD_ID"
      readonly PANEL_FUENTES=b7423d1ddb1cb1959607eef16d38e68eb549d3ef42662179031eb16e8521b93d
      # Mismo orden que huella_material en paquete.sh.
      declare -gra PANEL_ARCHIVOS=(deploy/panel/{Dockerfile.ensayo,temporal.cjs,origen.conf,entrada.cjs}
        tests/entrada-panel/paquete.cjs deploy/panel/paquete.sh)
      ;;
    *) echo 'Etiqueta de panel sin ensayo aprobado.' >&2; return 1 ;;
  esac
  readonly PANEL_TAG="$1"
}

comprobar_imagen_panel() {
  local datos
  datos=$(docker image inspect --format '{{.Id}} {{.Descriptor.digest}}' "$1") || return 1
  [[ $datos == "$PANEL_ID $PANEL_ID" ]] || {
    echo 'La imagen local no corresponde al manifiesto ensayado.' >&2
    return 1
  }
}

comprobar_repositorio_panel() {
  local modo
  modo=$("${AWS_CLI:-aws}" ecr describe-repositories --region "$REGION" --registry-id "$TARGET_ACCOUNT_ID" \
    --repository-names programa-cajas --query 'repositories[0].imageTagMutability' --output text) || return 1
  [[ $modo == IMMUTABLE ]] || { echo 'El panel requiere etiquetas inmutables sin excepciones.' >&2; return 1; }
}

plan_publicacion_panel() {
  local fuente huella clave estado
  for fuente in "${PANEL_ARCHIVOS[@]}"; do
    [[ -f $fuente && ! -L $fuente ]] || { echo 'Faltan fuentes del ensayo seleccionado.' >&2; return 1; }
  done
  huella=$(sha256sum -- "${PANEL_ARCHIVOS[@]}" | sha256sum | cut -d' ' -f1) || return 1
  [[ $huella == "$PANEL_FUENTES" ]] || { echo 'Las fuentes cambiaron desde el ensayo.' >&2; return 1; }
  comprobar_imagen_panel "$PANEL_ID" || return 1
  comprobar_repositorio_panel || return 1
  # Una denegación del servicio o una respuesta incompleta no acreditan ausencia.
  for clave in "imageTag=$PANEL_TAG" "imageDigest=$PANEL_ID"; do
    estado=$("${AWS_CLI:-aws}" ecr batch-get-image --region "$REGION" --registry-id "$TARGET_ACCOUNT_ID" \
      --repository-name programa-cajas --image-ids "$clave" \
      --query '[length(images),length(failures),failures[0].failureCode]' --output text) || return 1
    [[ $estado == $'0\t1\tImageNotFound' ]] || {
      echo 'La etiqueta o la imagen ya existe o no pudo confirmarse su ausencia.' >&2
      return 1
    }
  done
  printf 'Fuentes y manifiesto comprobados. Etiqueta disponible en Ohio · %s\n' "$PANEL_TAG"
}

comprobar_imagen_panel_remota() {
  local datos
  datos=$("${AWS_CLI:-aws}" ecr describe-images --region "$REGION" --registry-id "$TARGET_ACCOUNT_ID" \
    --repository-name programa-cajas --image-ids "imageTag=$PANEL_TAG" \
    --query 'imageDetails[0].[imageDigest,length(imageTags),imageTags[0]]' --output text) || return 1
  [[ $datos == "$PANEL_ID"$'\t1\t'"$PANEL_TAG" ]] || {
    echo 'La imagen remota difiere o comparte etiquetas. Detener la operación.' >&2
    return 1
  }
  printf 'Manifiesto con una única etiqueta comprobado en ECR · %s · %s\n' "$PANEL_TAG" "$PANEL_ID"
}
