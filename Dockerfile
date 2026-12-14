FROM node:24-alpine AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM dependencies AS builder
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3001 HOSTNAME=0.0.0.0
RUN apk add --no-cache poppler-utils libreoffice-writer font-noto font-noto-bengali && addgroup -S -g 1001 droply && adduser -S -u 1001 -G droply droply
COPY --from=builder --chown=droply:droply /app/.next ./.next
COPY --from=builder --chown=droply:droply /app/node_modules ./node_modules
COPY --from=builder --chown=droply:droply /app/public ./public
COPY --from=builder --chown=droply:droply /app/package.json /app/package-lock.json /app/next.config.mjs /app/server.mjs ./
COPY --from=builder --chown=droply:droply /app/server ./server
COPY --from=builder --chown=droply:droply /app/lib/protocol.mjs ./lib/protocol.mjs
USER droply
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 CMD node -e "fetch('http://127.0.0.1:3001/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.mjs"]
