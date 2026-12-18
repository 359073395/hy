FROM node:24-alpine3.23 AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN corepack enable && corepack prepare pnpm@11.25.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm exec next build

FROM node:24-alpine3.23 AS nodebin

FROM alpine:3.23 AS runtime
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0 DATA_DIR=/app/data
# The database runs in Compose's db service. Web backups only need the matching client.
RUN apk add --no-cache ca-certificates libstdc++ libatomic postgresql17-client tar gzip \
    && pg_dump --version | grep -E 'PostgreSQL\) 17\.' \
    && ! command -v postgres
COPY --from=nodebin /usr/local/bin/node /usr/local/bin/node
RUN node --version && addgroup -g 1001 knowledge && adduser -D -H -u 1001 -G knowledge knowledge \
    && mkdir -p /app/data && chown knowledge:knowledge /app /app/data
COPY --from=build --chown=knowledge:knowledge /app/.next/standalone ./
COPY --from=build --chown=knowledge:knowledge /app/.next/static ./.next/static
COPY --from=build --chown=knowledge:knowledge /app/public ./public
COPY --from=build --chown=knowledge:knowledge /app/deploy/migrations ./deploy/migrations
COPY --from=build --chown=knowledge:knowledge /app/deploy/admin-account.cjs /app/deploy/password.cjs ./deploy/
COPY --from=build --chown=knowledge:knowledge /app/VERSION ./VERSION
USER knowledge
RUN node -e "require('pg')" && pg_dump --version && tar --version && gzip --version
EXPOSE 3000
ENTRYPOINT []
CMD ["node", "server.js"]
