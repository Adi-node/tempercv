# puppeteer-core 26.3.0 — PDF export notes (2026-12-25)

[T] tested here (host Chromium 159 / trixie image with Chromium 156, Docker 29.10). [t] installed types.
[d] docs. [?] not verified.

## page.pdf / setContent

- `page.pdf()` → `Promise<Uint8Array>`, **not a Buffer** [t][T]. Send `Buffer.from(pdf)`.
- `preferCSSPageSize` (default false): CSS `@page` size beats `format/width/height`. Set true. Default format is `letter`.
- `printBackground` default false (set true). `margin` default none.
- `tagged` default **true**, marked experimental; output has `/StructTreeRoot` [T].
- `waitForFonts` default true (awaits `document.fonts.ready`); works with page JS disabled [T].
- `timeout` default 30 000 ms. Screen CSS: `page.emulateMediaType('screen')` (default is print).
- `setContent(html, {waitUntil, timeout, signal})`; waitUntil: `load` (default), `domcontentloaded`, `networkidle0`, `networkidle2` [t]. Self-contained HTML needs only `load`.
## Locking the page down

```ts
await page.setJavaScriptEnabled(false); // before setContent
await page.setRequestInterception(true);
page.on('request', (r) =>
  r.url().startsWith('data:') ? r.continue() : r.abort(),
);
```

- [T] With both: inline script did not run; `<link>` and `<img>` requests were aborted; a local server got 0 requests.
- [?] Interception is not a full network firewall (preconnect/DNS, WebSocket/WebRTC are not request events).
  Also escape all user text, send a CSP `<meta>` (`default-src 'none'; style-src 'unsafe-inline'; font-src data:`).
- `launch({pipe: true})` avoids opening a DevTools TCP port. puppeteer-core needs `executablePath`.
## Chromium in Docker

- `apt-get install -y --no-install-recommends chromium fonts-croscore` → `/usr/bin/chromium`.
  `chromium` pulls its shared libs as Depends (the package alone is ~324 MB installed) [d].
- Fonts: `fonts-croscore` = Tinos, Arimo, Cousine (metric-compatible with Times New Roman, Arial, Courier New).
  `fc-match "Times New Roman"` → Tinos [T]; `fonts-liberation` is the near-equivalent; one of them suffices.
  CJK/Indic names would need `fonts-noto-*` [?].
- Image: Node + chromium + both font packages = 1.38 GB disk, 371 MB compressed [T].
- puppeteer adds `--disable-dev-shm-usage`, `--headless=new`, `--disable-background-networking` by default [T].
  Docker's `/dev/shm` is 64 MB [T]; no need to add the flag or `--shm-size`.
### Sandbox (non-root `USER node`)

| Setup                                                | Result [T]                                                              |
| ---------------------------------------------------- | ----------------------------------------------------------------------- |
| default seccomp                                      | **fails**: "No usable sandbox!"                                         |
| default seccomp + `chromium-sandbox` (setuid helper) | **fails**: "Failed to move to new namespace … Operation not permitted"  |
| `--no-sandbox`                                       | works                                                                   |
| `seccomp=unconfined`                                 | works, sandbox on (but drops syscall filtering for the whole container) |
| default profile + allow `clone,unshare,setns,chroot` | works, sandbox on                                                       |
- Default profile allows `unshare`/`setns` and namespace `clone` only with CAP_SYS_ADMIN (moby/profiles). Do not add that cap.
- Custom profile: append `{"names":["clone","unshare","setns","chroot"],"action":"SCMP_ACT_ALLOW"}` to
  moby `default.json` `syscalls`; run with `--security-opt seccomp=chrome.json`. Not minimised [?].
  Many PaaS hosts do not allow custom profiles [?].
- `--no-sandbox`: a renderer exploit gets the API process's user, incl. its env secrets and DB. Puppeteer docs:
  only for content you absolutely trust. Here the HTML is our template + escaped text, JS off, network blocked,
  so it is a defensible fallback. Ubuntu 23.10+ hosts may also need an AppArmor change for the sandbox [d][?].
  puppeteer adds `--no-sandbox` by itself only if env `PUPPETEER_DANGEROUS_NO_SANDBOX=true` (source).
### Memory and processes

- One browser rendering a short A4 page: container cgroup ~180 MB warm (~30 MB idle Node included);
  ~400 MB seen on the very first run (likely page cache, no `--init` run). Passed with `--memory 256m` [T].
  Plan ≥512 MB for the real API + 1 concurrent render; serialise renders. PDF step ~20 ms (launch not timed).
- Without `--init`, Node as PID 1 had 20 zombies after 5 launch/close cycles; with `--init`, 0 [T].
  Use `docker run --init` / compose `init: true`, or `tini` as ENTRYPOINT if the host has no such option.
## Base image and pnpm 12

- `node:26-trixie-slim` exists (amd64, arm64; ~87 MB compressed) and ran Node 26.15.1 [T].
- No corepack and no pnpm in it [T]. `npm install -g pnpm@12.28.0` works [T]
  (alternative: `COPY --from=ghcr.io/pnpm/pnpm:12 /opt/pnpm /opt/pnpm` + symlink [d]).
```dockerfile
FROM node:26-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-croscore && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@12.28.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter "@tempercv/api..."
COPY tsconfig.base.json ./
COPY apps/api apps/api
COPY packages/shared packages/shared
USER node
WORKDIR /app/apps/api
CMD ["node", "--import", "tsx", "src/index.ts"]
```

- [T] up to the install line (without apps/web's package.json; frozen lockfile accepted). Lines after it [?].
- **`tsx` is a devDependency**: `--prod` drops it [T]. Either move `tsx` to `dependencies` and add `--prod`
  (node_modules 141 MB) or install dev deps (325 MB, includes root biome etc.) [T].
- `.dockerignore` is required (none exists): `node_modules`, `.env*`, `resume`, `test_resumes`,
  `resume_template`, the blueprint, `.git`.
  Sources: pptr.dev/troubleshooting · pnpm.io/docker, /installation · packages.debian.org/trixie/{chromium,fonts-croscore} ·
  github.com/moby/profiles (seccomp/default.json)
