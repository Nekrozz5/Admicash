# El contexto contiene solo la sonda y el runtime extraído de la candidata verificada.
FROM scratch
ADD runtime.tar /
WORKDIR /app
COPY entrada.cjs ./deploy/panel/entrada.cjs
USER 1000:1000
ENTRYPOINT ["/usr/local/bin/node", "/app/deploy/panel/entrada.cjs"]
