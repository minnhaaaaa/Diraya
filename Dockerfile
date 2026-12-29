FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates poppler-utils tesseract-ocr tesseract-ocr-ara tesseract-ocr-eng \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /srv/diraya

FROM runtime AS dependencies
RUN npm install --global pnpm@10.31.0 --no-audit --no-fund
WORKDIR /srv/diraya/packages/company-brain
COPY packages/company-brain/package.json packages/company-brain/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod

FROM dependencies AS host-dependencies
WORKDIR /srv/diraya/packages/teams-host
COPY packages/teams-host/package.json packages/teams-host/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod

FROM dependencies AS build
WORKDIR /srv/diraya/packages/web
COPY packages/web/package.json packages/web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod=false
COPY packages/company-brain/src/application.ts packages/company-brain/src/source-contract.ts packages/company-brain/src/setup-contract.ts ../company-brain/src/
COPY packages/web/next.config.mjs packages/web/postcss.config.mjs packages/web/tsconfig.json ./
COPY packages/web/walkthrough/story.json ./walkthrough/story.json
COPY packages/web/app/ ./app/
COPY packages/web/public/ ./public/
RUN pnpm build && CI=true pnpm prune --prod

FROM runtime AS worker
WORKDIR /srv/diraya/packages/company-brain
COPY --from=dependencies /srv/diraya/packages/company-brain/node_modules ./node_modules
COPY packages/company-brain/package.json packages/company-brain/host.mjs packages/company-brain/*.sql ./
COPY --from=host-dependencies /srv/diraya/packages/teams-host/node_modules ../teams-host/node_modules
COPY packages/teams-host/package.json packages/teams-host/schema.sql ../teams-host/
COPY packages/teams-host/src/ ../teams-host/src/
COPY packages/company-brain/src/ ./src/
COPY deploy/azure/runtime-grants.sql deploy/azure/bind-tenant.sql /srv/diraya/deploy/azure/
USER node
RUN node --input-type=module -e "import { checkPdfTools } from './src/pdf.ts'; import { createHost } from './host.mjs'; await checkPdfTools()"
CMD ["node", "src/worker-start.ts"]

FROM worker AS application
WORKDIR /srv/diraya/packages/web
COPY --from=build /srv/diraya/packages/web/node_modules ./node_modules
COPY --from=build --chown=node:node /srv/diraya/packages/web/.next ./.next
COPY --from=build /srv/diraya/packages/web/public ./public
COPY packages/web/package.json packages/web/next.config.mjs packages/web/start-application.mjs ./
EXPOSE 3000
CMD ["node", "start-application.mjs"]
