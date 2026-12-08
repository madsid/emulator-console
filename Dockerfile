# Emulator Console image. Run with host networking so it can reach emulators on
# 127.0.0.1 and itself stays on loopback (see README: "Run with Docker").
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts && npm rebuild esbuild
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production \
    EMULATOR_CONSOLE_EMULATOR_HOME=/data/emulator \
    EMULATOR_CONSOLE_DATA_DIR=/data/emulator-console
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/bin ./bin
COPY --from=build /app/catalog ./catalog
COPY LICENSE NOTICE README.md ./
USER node
ENTRYPOINT ["node", "bin/emulator-console.js", "start", "--no-open"]
