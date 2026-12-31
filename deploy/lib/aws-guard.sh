reject_exported_credentials() {
  if [[ -v AWS_ACCESS_KEY_ID || -v AWS_SECRET_ACCESS_KEY || -v AWS_SESSION_TOKEN ||
        -v AWS_SECURITY_TOKEN || -v AWS_ROLE_ARN || -v AWS_WEB_IDENTITY_TOKEN_FILE ]]; then
    printf '%s\n' 'Error: Hay credenciales AWS exportadas que pueden prevalecer sobre AWS_PROFILE; elimínalas del entorno antes de ejecutar el script.' >&2
    return 1
  fi
}

# El comprobante es texto de datos. Nunca ejecutar su contenido.
verificar_candidata() {
  local -a datos
  [[ -f $CANDIDATA_REGISTRO && ! -L $CANDIDATA_REGISTRO ]] || {
    echo 'Falta el comprobante de candidate test.' >&2; return 1
  }
  mapfile -t datos <"$CANDIDATA_REGISTRO"
  [[ ${#datos[@]} == 3 && ${datos[0]} =~ ^[a-f0-9]{64}$ &&
     ${datos[1]} =~ ^sha256:[0-9a-f]{64}$ && ${datos[2]} =~ ^sha256:[0-9a-f]{64}$ &&
     ${datos[1]} != "${datos[2]}" ]] || { echo 'Comprobante inválido.' >&2; return 1; }
  local huella
  huella=$(huella_candidata) || return 1
  [[ $huella == "${datos[0]}" && $(id_candidata "$CANDIDATA_WEB") == "${datos[1]}" &&
     $(id_candidata "$CANDIDATA_ENTRADA") == "${datos[2]}" ]] || {
    echo 'Las fuentes o imágenes cambiaron desde candidate test.' >&2; return 1
  }
  ID_WEB_ENSAYADA=${datos[1]}
  ID_ENTRADA_ENSAYADA=${datos[2]}
  # ECR compara manifiestos. Un ID de configuración del motor clásico no basta.
  local id
  for id in "$ID_WEB_ENSAYADA" "$ID_ENTRADA_ENSAYADA"; do
    [[ $(docker image inspect --format '{{.Descriptor.digest}}' "$id") == "$id" ]] || {
      echo 'No se pudo confirmar el digest del manifiesto local.' >&2; return 1
    }
  done
}
