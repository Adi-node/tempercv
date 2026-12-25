# P3.7 — the API container: Node plus the headless Chromium that prints the
# PDF export. Build from the repo root:
#   docker build -f apps/api/Dockerfile -t tempercv-api .
# Run with --init (Chromium children are reaped) and the .env values passed
# in; nothing secret is baked into the image. See docs/notes/puppeteer.md.
FROM node:26-trixie-slim

# fonts-croscore is Tinos, the template's first font.
RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium fonts-croscore \
  && rm -rf /var/lib/apt/lists/*
# Node 26 ships no corepack.
RUN npm install -g pnpm@12.28.0

WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
# Dev dependencies stay: tsx runs the server.
RUN pnpm install --frozen-lockfile --filter "@tempercv/api..."
COPY tsconfig.base.json ./
COPY apps/api apps/api
COPY packages/shared packages/shared

# Chromium's sandbox cannot start under Docker's default seccomp profile. It
# only ever prints our own template, with scripts and network requests off.
ENV CHROMIUM_NO_SANDBOX=1
USER node
WORKDIR /app/apps/api
EXPOSE 3000
CMD ["node", "--import", "tsx", "src/index.ts"]
