# FreightParity — Production Container (Zero external npm deps)
FROM node:24-alpine

WORKDIR /app

# Copy application source (pure ESM, zero node_modules needed)
COPY --chown=node:node . .

# Persistent SQLite directory for WAL database & backups
RUN mkdir -p /data/sqlite && chown -R node:node /data/sqlite /app

ENV NODE_ENV=production \
    PORT=4310 \
    HOST=0.0.0.0 \
    DB_PATH=/data/sqlite/app.sqlite \
    SQLITE_JOURNAL_MODE=WAL

VOLUME /data/sqlite
EXPOSE 4310

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4310) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

USER node

CMD ["node", "src/server.js"]
