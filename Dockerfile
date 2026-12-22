# Silent Night relay only. The web is a static Vite build deployed separately (Vercel, see vercel.json and middleware.ts).
# Build:  docker compose up -d --build      Health: GET /api/health
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY server/package.json server/package-lock.json ./
# plain JavaScript, no build step and no native modules: install scripts are never run
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
# the relay's own files; .dockerignore keeps the tests, the .env and the local cache out of the build
COPY server/*.js ./
COPY server/proto ./proto
# inside the container the relay listens on every interface, which it only agrees to do with
# SILENTNIGHT_PROXY_SECRET set (docker-compose.yml publishes the port on the host's loopback only).
# The cache volume is the only writable path: the caps on paid starts are kept there across restarts.
ENV RELAY_HOST=0.0.0.0 RELAY_PORT=8790 CACHE_DIR=/app/cache
RUN mkdir -p /app/cache && chown node:node /app/cache
VOLUME ["/app/cache"]
USER node
EXPOSE 8790
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:8790/api/health >/dev/null || exit 1
CMD ["node", "relay.js"]
