# Misma revisión y misma compilación Next.js que la imagen web. Se comprueba el digest antes del build.
FROM programa-cajas:build-596e1d0-r3 AS web
FROM postgres:16.13-alpine
COPY --from=web /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=web /app/ ./
COPY lib/ ./lib/
COPY scripts/seed_cafeteria.js scripts/seed_demo.js ./scripts/
COPY deploy/demo/*.js ./demo/
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
RUN mkdir -p .next/server/route-cache && chown postgres:postgres .next/server/route-cache
USER postgres
RUN node -e "require('sharp');require('./scripts/seed_demo')" && test -s .next/BUILD_ID
ENTRYPOINT ["node", "demo/servicio.js"]
CMD []
