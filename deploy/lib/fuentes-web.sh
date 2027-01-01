#!/usr/bin/env bash
# Rutas separadas por NUL para tar y para la huella de la candidata.
set -euo pipefail
modo=${1-}
archivos=(database server lib scripts package.json)
case $modo in
  candidata) archivos+=(Dockerfile .dockerignore) ;;
  ventana|persistente) archivos+=(tests/entrada-panel deploy/panel) ;;
  continuidad) archivos+=(tests/continuidad tests/e2e/helpers tests/postgres-fixture.js playwright.config.js) ;;
  *) echo 'Modo de empaquetado desconocido.' >&2; exit 64 ;;
esac

# El panel sin navegador no compila la aplicación.
if [[ $modo == persistente ]]; then
  exec git ls-files -co --exclude-standard -z -- "${archivos[@]}"
fi
archivos+=(app components public jsconfig.json package-lock.json next.config.js
  tailwind.config.js postcss.config.js proxy.js instrumentation.js)

# Solo los recursos optimizados que se importan en la interfaz. Evitar que una
# copia local sin seguimiento o un enlace oculte un archivo ausente en Git.
imagenes=(
  biblioteca-imagenes/correccion/admicash-3-logotipo-528.webp
  biblioteca-imagenes/correccion/admicash-5-icono-192.png
  biblioteca-imagenes/correccion/admicash-7-simbolo-120.webp
)
git ls-files --cached --error-unmatch -- "${imagenes[@]}" >/dev/null
for ruta in "${imagenes[@]}"; do
  [[ -f $ruta && -s $ruta && ! -L $ruta && ! -L biblioteca-imagenes && ! -L biblioteca-imagenes/correccion ]] ||
    { echo "Imagen ausente, vacía o simbólica: $ruta" >&2; exit 65; }
done

git ls-files -co --exclude-standard -z -- "${archivos[@]}" |
  LC_ALL=C sort -zu |
  while IFS= read -r -d '' ruta; do
    [[ -f $ruta && ! -L $ruta ]] || { echo 'Fuente ausente o simbólica.' >&2; exit 65; }
    case $ruta in
      */.env*|*/backups/*|*.pem|*.key|*.dump|*.log) exit 65 ;;
      Dockerfile|.dockerignore|*.js|*.jsx|*.css|*.json|*.svg) ;;
      *) if [[ $modo == candidata ]]; then
           echo 'Revisa el tipo de fuente antes de empaquetarlo.' >&2
           exit 65
         fi ;;
    esac
    printf '%s\0' "$ruta"
  done
printf '%s\0' "${imagenes[@]}"
