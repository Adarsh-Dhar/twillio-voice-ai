# ClaimMate staging deployment guide

This guide covers standing up a **staging** environment — a deployment that is
production-like but isolated from real user data. Do not point staging at the
production database or reuse production secrets.

## 1. Prerequisites

- Node.js 22+ and pnpm 9.10 (`corepack enable` or `npm i -g pnpm@9.10.0`)
- PostgreSQL 16 (managed instance or container)
- A public HTTPS hostname for the API (required for Twilio webhooks and the
  voice media WebSocket)
- Optional: Redis (caching layer; the app degrades without it but expect more
  DB load), a secret manager if you want `sm://` credential references

## 2. Environment variables

Copy `.env.example` to `.env.staging` (never commit it) and fill in:

### Required

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Staging Postgres connection string |
| `JWT_SECRET` | Session token signing — generate a fresh random value (`openssl rand -hex 32`) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI` | Google sign-in; create a **separate** OAuth client for staging |
| `PORT` | API port (default 5175) |
| `FRONTEND_URL` | Comma-separated allowed CORS origins for the staging frontend |
| `PUBLIC_BASE_URL` | Public `https://` URL of the API — used to build Twilio webhook + stream URLs |

### Voice / AI

| Variable | Purpose |
|---|---|
| `GEMINI_API_KEY` | Gemini Live voice + text reasoning |
| `GEMINI_LIVE_MODEL` | e.g. `gemini-3.8-live` — confirm your key can access it |
| `GEMINI_TEXT_MODEL` / `GEMINI_TEXT_FALLBACK_MODEL` / `GEMINI_TEXT_BASE_URL` | Optional overrides for text reasoning |
| `GEMINI_LIVE_LANGUAGE_CODE` | e.g. `en-US` |

### Twilio (only when testing real calls)

| Variable | Purpose |
|---|---|
| `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` | Twilio credentials |
| `TWILIO_FROM_NUMBER` | Purchased number that places calls |
| `TWILIO_ALLOWED_NUMBERS` | Comma-separated dial allowlist — keep minimal |
| `TWILIO_OWNER_NUMBER` | Handoff destination |

Webhook endpoints Twilio must reach (set these in the Twilio console or via
`StatusCallback`/`Twiml` params, which the app already builds from
`PUBLIC_BASE_URL`):

- `POST {PUBLIC_BASE_URL}/api/twilio/consent?token=...` — call consent prompt
- `POST {PUBLIC_BASE_URL}/api/twilio/status?token=...` — call status callback
- `WSS  {PUBLIC_BASE_URL}/media/twilio` — media stream (auto-derived)

All three are signature-verified with `TWILIO_AUTH_TOKEN`; the per-call token
in the URL is a signed, expiring grant.

### Platform administration

| Variable | Purpose |
|---|---|
| `PLATFORM_ADMIN_ACCOUNT_IDS` | Comma-separated `Account.id` values allowed on `/admin/*` routes. Without it **no one** can administer integrations. |
| `INSURER_API_ALLOWED_HOSTS` | Exact hostnames the generic `api` insurer adapter may call (SSRF allowlist). Empty = API adapter cannot call anything. |
| `SECRET_MANAGER_BASE_URL` / `SECRET_MANAGER_TOKEN` | Optional external secret store for `sm://` credential references. `env:VAR_NAME` references work without it. |

### Optional

`REDIS_URL`, `VAPID_*` (web push), `DEFAULT_TIMEZONE`, `ASK_USER_TIMEOUT_MS`,
`MAX_CALL_DURATION_MINUTES`, `LOOP_*`, extraction thresholds, `LOG_LEVEL`,
`OCR_LANGUAGES`, worker poll intervals (`*_POLL_MS`).

**Never** set `TEST_MODE=true` in staging/production — the server refuses to
boot if `TEST_MODE=true` and `NODE_ENV=production`.

## 3. Database setup

```bash
# From the repo root, with staging env loaded
pnpm install --frozen-lockfile
pnpm run db:generate
DATABASE_URL="$STAGING_DATABASE_URL" pnpm exec prisma migrate deploy
```

Verified on a disposable database: all 43 migrations apply cleanly and the
resulting schema matches `prisma/schema.prisma` (the only diff is a
Postgres 63-char index-name truncation — cosmetic).

## 4. Build and start

```bash
pnpm run typecheck
pnpm run build            # builds api-server bundle + phone-agent static assets
cd artifacts/api-server && node --enable-source-maps ./dist/index.mjs
```

The API serves the built frontend from `artifacts/phone-agent/dist/public`
when it exists. `render.yaml` already encodes this pipeline for Render
(`prisma migrate deploy` at build time, then start).

## 5. Health checks

- `GET /api/healthz` → `{"status":"ok"}` (no auth)
- `GET /api/healthz/gemini` → Gemini text-client stats (no auth — check it
  does not leak anything sensitive before exposing publicly)
- After deploy: sign in via Google, create a claim, upload a document,
  confirm the workflow timeline advances.

## 6. Rollback

- **Code**: redeploy the previous build artifact / git ref.
- **Database**: migrations are forward-only. Before deploying, take a
  snapshot/backup (`pg_dump` or provider snapshot). To roll back schema,
  restore the snapshot — there is no `migrate reset` path in production.
- **Integration config**: admin integration changes are audit-logged in
  `AdminAuditEvent`; disable an integration via `/admin/integrations` rather
  than deleting rows.

## 7. Integration readiness

- **Gemini**: needs `GEMINI_API_KEY` + `GEMINI_LIVE_MODEL`. Test order: text
  extraction first (`GEMINI_TEXT_*`), then a browser voice session
  (`/media/browser`), then a real Twilio call.
- **Twilio**: needs account SID/auth token, a purchased number, the public
  HTTPS base URL, and the dial allowlist. Start with `TWILIO_ALLOWED_NUMBERS`
  set to a single test number you control.
- **Insurer adapters**: `manual` works today (prepares submission packages,
  never auto-sends). `voice` prepares authorized calls. `api` requires a real
  partner `baseUrl` + credentials + `INSURER_API_ALLOWED_HOSTS` entry.
  `edi`/`sftp` are honest placeholders — they report `supported: false` until
  a real transport is configured; do not demo them as working.
