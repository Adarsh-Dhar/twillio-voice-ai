# ClaimMate

A single-user AI insurance claims assistant. One policyholder account manages claims,
insurers, policy documents and call transcripts; an AI voice agent (Gemini Live + Twilio)
makes outbound calls to insurers on the user's behalf.

## Product model

- **User** — a single policyholder account, created via Google sign-in. All users are
  individuals; there is no business/service-provider role.
- **Insurer contacts** — records the user creates manually (name, phone, email,
  department). Insurers never register or log in; `POST /api/contacts` creates them.
  These are stored as locally owned `Account` rows with `isService: true` so they stay
  distinguishable from login accounts (`isService: false`, `ownerId: null`).
- **Claims** — the central unit. Each claim links an insurer contact, policy documents,
  AI analysis (missing documents, rejection analysis, settlement comparison, appeal
  drafts), a timeline of events, and call transcripts. AI-proposed claim updates
  require human approval.

## Architecture

- `artifacts/api-server` — Express + Prisma API. Routes: `auth`, `claims`, `calls`,
  `contacts`, `contactFiles`, `twilioWebhooks`, `health`.
- `artifacts/phone-agent` — React + Vite frontend. `IndividualApp` is the only app;
  routes are `/claims`, `/claims/:id`, `/calls`, `/contacts`, `/contacts/:id`.
- `prisma/` — schema and migrations at the repo root.

## Removed from the original phone-agent codebase

Business accounts and dashboards, role selection, Google Calendar booking, generic
tasks/calendar/knowledge/questions/personal-assistant features, agent autonomy
settings, intro calls, business hours/closures, the generic task scheduler,
Resend/WhatsApp fallback messaging, and the `calendar.events` Google OAuth scope.

Shared call infrastructure (Conversation/Message models, transcripts, consent and
AI-disclosure handling) is intentionally preserved — the voice pipeline depends on it.

## Running Tests

Tests run against a real PostgreSQL database. All commands from the **repo root** unless noted.

1. Start the test database: `docker-compose up -d postgres-test`
2. Point at it (the name must end in `_test`):
   `export TEST_DATABASE_URL="postgresql://phoneagent:phoneagent_password@localhost:5435/phone_agent_test"`
3. Apply migrations to the test DB (the `prisma/` folder is at the repo root):
   `DATABASE_URL="$TEST_DATABASE_URL" npx prisma migrate deploy`
4. Check that the new schema landed:
   `docker exec phone-agent-postgres-test psql -U phoneagent -d phone_agent_test -c '\d "PushSubscription"' -c '\d "Call"'`
   (Call must show outcome, outcomeSummary, confirmedAt, confirmationRef.)
5. Run: `pnpm --filter @workspace/api-server test` and `pnpm typecheck`

`vitest.setup.ts` refuses to run unless `TEST_DATABASE_URL` is set and its database name ends in `_test`,
and it overrides `DATABASE_URL` with it, so tests can never touch your dev or prod database.

## Settings

### Timezone Settings

- `DEFAULT_TIMEZONE` (default: Asia/Kolkata) - Default timezone for date/time resolution when user timezone is not set

## Environment Variables

See `.env.example` for the full list. Required for core functionality:

- `DATABASE_URL` / `TEST_DATABASE_URL` - PostgreSQL
- `JWT_SECRET` - session tokens
- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI` - Google sign-in (no Calendar scope)
- `GEMINI_API_KEY` (+ optional `GEMINI_LIVE_MODEL`, `GEMINI_ANALYSIS_MODEL`, `GEMINI_TEXT_*`)
- `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` / `TWILIO_FROM_NUMBER` - outbound calling
- `PUBLIC_BASE_URL` - public https URL of the API (Twilio webhooks + voice streaming)
- `TWILIO_ALLOWED_NUMBERS` - dial allowlist; keep it restrictive until a per-user
  destination policy replaces it
- `TWILIO_OWNER_NUMBER` - handoff destination
