FROM oven/bun:1 AS deps
WORKDIR /app
COPY package.json bun.lock* ./
# Nenhuma dependência precisa de lifecycle scripts (postinstall etc.): não executa nenhum.
RUN bun install --frozen-lockfile --ignore-scripts

FROM oven/bun:1 AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN bun run build

FROM oven/bun:1 AS run
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
COPY --from=build --chown=bun:bun /app/.next/standalone ./
COPY --from=build --chown=bun:bun /app/.next/static ./.next/static
# Usuário sem privilégio (uid 1000, já existe na imagem oven/bun). O acesso ao
# /var/run/docker.sock vem do grupo dono do socket, adicionado em tempo de
# execução pelo docker-compose (group_add: DOCKER_GID), pois o GID muda de host para host.
USER bun
EXPOSE 3000
# /login é pública, então serve de sonda sem precisar de sessão.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:3000/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["bun", "server.js"]
