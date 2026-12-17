FROM node:22-bookworm-slim AS base
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global npm@11.21.3

FROM base AS acquisition-base
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg python3 python3-venv \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/yt-dlp \
    && /opt/yt-dlp/bin/pip install --no-cache-dir yt-dlp==2026.12.12 yt-dlp-ejs==0.9.0
ENV PATH="/opt/yt-dlp/bin:$PATH"

FROM base AS build

ENV PRISMA_SKIP_POSTINSTALL_GENERATE=true
WORKDIR /workspace

COPY web/api/package.json web/api/package-lock.json ./web/api/
COPY packages/database/prisma ./packages/database/prisma
WORKDIR /workspace/web/api
RUN npm ci
RUN mkdir -p /workspace/node_modules/@prisma \
    && ln -s /workspace/web/api/node_modules/@prisma/client /workspace/node_modules/@prisma/client
COPY web/api ./
RUN npm run db:generate && npm run build

# One-shot: applies pending Prisma migrations, then exits.
FROM build AS migrate
CMD ["npm", "run", "db:migrate:deploy"]

FROM base AS production

ENV NODE_ENV=production \
    PRISMA_SKIP_POSTINSTALL_GENERATE=true
WORKDIR /app

COPY web/api/package.json web/api/package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /workspace/web/api/node_modules/.prisma/client ./node_modules/.prisma/client
COPY --from=build /workspace/web/api/dist ./dist

USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]

FROM acquisition-base AS youtube-acquirer

ENV NODE_ENV=production \
    PRISMA_SKIP_POSTINSTALL_GENERATE=true
WORKDIR /app

COPY web/api/package.json web/api/package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /workspace/web/api/dist ./dist

USER node
CMD ["node", "dist/infra/workers/youtube-acquisition.worker.js"]
