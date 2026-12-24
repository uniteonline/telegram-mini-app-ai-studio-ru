FROM node:22-alpine

WORKDIR /app

COPY package.json ./
COPY server ./server
COPY web ./web

USER node

EXPOSE 3200

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT:-3200}/health || exit 1

CMD ["node", "server/index.mjs"]
