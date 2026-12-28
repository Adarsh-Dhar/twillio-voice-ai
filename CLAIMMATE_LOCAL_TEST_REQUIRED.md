# Local testing required

Code-only work stops here. Everything below needs your machine, credentials or a phone.

## Already run (Mac, 2026-12-28, live Postgres on :5435)
| Check | Result |
|---|---|
| `pnpm install --frozen-lockfile` | passed, lockfile up to date |
| `pnpm run db:generate` | passed (Prisma Client 6.19.3) |
| `pnpm run typecheck` | passed — libs + api-server + phone-agent, no errors |
| `pnpm run build` | passed — api-server bundle + phone-agent Vite build |
| `pnpm --filter @workspace/api-server test` | **176 passed / 0 failed** (30 files, ~15s) |
| Reminder concurrency regression (`claimActions.test.ts`) | passed |
| Settlement version concurrency regression (`settlementConcurrency.test.ts`) | passed |
| Policy document search (`claimCopilotPolicySearch.test.ts`) | passed |

## NOT RUN (still needs manual verification)
- Notification inbox in a real browser (persistent retrieval, unread counter, mark read/all read, refresh on new events)
- Full claim journey end-to-end: policy upload → evidence extraction → claim creation → insurer call → action generation → reminder → settlement analysis → appeal
- Live Gemini session and live Twilio call with real credentials
- Transcript persistence during an actual call

## Credentials (in `.env`, never in chat or Git)
`DATABASE_URL`, `TEST_DATABASE_URL` (name ends `_test`), `JWT_SECRET`, `GEMINI_API_KEY`, `GEMINI_LIVE_MODEL`,
`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, `TWILIO_ALLOWED_NUMBERS`, `TWILIO_OWNER_NUMBER`, `PUBLIC_BASE_URL`.
Leave `GEMINI_LIVE_LANGUAGE_CODE` unset.

## Commands (Node 22+, pnpm 9.10, Docker)
    cp .env.example .env
    docker compose up -d postgres
    docker compose exec postgres createdb -U phoneagent phone_agent_test
    pnpm install --frozen-lockfile
    pnpm run db:generate
    pnpm exec prisma migrate deploy
    DATABASE_URL="<TEST_DATABASE_URL>" pnpm exec prisma migrate deploy
    pnpm --filter @workspace/api-server test

Two terminals, plus a tunnel for Twilio (put its https URL in PUBLIC_BASE_URL):

    cd artifacts/api-server && DOTENV_CONFIG_PATH=../../.env PORT=5175 pnpm run dev
    cd artifacts/phone-agent && PORT=5173 pnpm run dev
    ngrok http 5175

## Manual checks (use made-up or redacted documents)
1. Two claims under one insurer, different files: nothing crosses over.
2. Open a cited source; check the quote and page yourself.
3. Call and press 2, then call and wait: timeline shows refused, then timeout, with no transcript.
4. Press 1: check two-way audio, each language, and that the last words before hang-up are saved.
5. Try menu keys (`w` = half-second pause) against your own test menu.
6. Correct and confirm every proposed field, then refresh.
7. Archive, restore, and delete a claim.
8. Notification inbox: trigger a reminder/settlement event, confirm it appears unread, mark read / mark all read, refresh the page and confirm persistence.

## Known limits
- Menu keys are a fixed, pre-typed sequence sent before consent; the AI cannot hear the menu.
- `@google/genai` stays at 1.52.0. Test an upgrade separately with your key.
- Odia consent wording is played in English.
- `start-all.sh` still expects Homebrew PostgreSQL.
