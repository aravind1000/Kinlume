FROM node:24-alpine AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:24-alpine AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=dependencies /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 nexus
COPY --from=builder --chown=nexus:nodejs /app/public ./public
COPY --from=builder --chown=nexus:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nexus:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nexus:nodejs /app/scripts/verify-sharp-runtime.mjs ./scripts/verify-sharp-runtime.mjs
RUN mkdir -p /app/.nexus-data/uploads /app/.next/cache \
    && chown -R nexus:nodejs /app/.nexus-data /app/.next/cache
USER nexus
EXPOSE 3000
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health/live').then((response)=>process.exit(response.ok?0:1),()=>process.exit(1))"]
CMD ["node", "server.js"]
