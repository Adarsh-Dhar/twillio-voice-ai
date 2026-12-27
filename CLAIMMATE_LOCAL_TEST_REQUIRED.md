# Local testing required

Code-only work stops here. Everything below needs your machine, credentials or a phone.

## Already run (sandbox)
| Check | Result |
|---|---|
| Targeted claim, audio, Twilio, prompt and isolation tests (Prisma faked or unused) | 27 passed; the run still exits 1 with 3 unhandled errors because Prisma's engine is missing here |
| API and frontend bundle builds | passed (re-verified after ClaimMate refactor) |
| All migration SQL on an empty PostgreSQL 16, via psql | applied |
| Strict typecheck | FAILS: pre-existing errors remain (frontend down to 1 in `TestCallWidget.tsx`; API count unchanged from original) |
| `outboundRoutes.test.ts` after contact-route rewrite | 7 passed |
| Full vitest suite | 361 passed / 24 failed / 1 skipped — failures are pre-existing service-level tests (callLifecycle, introCall, loopSweeper, reconcileTasks, extractionValidation, demoChatPrompt, hardening, callSchedulerFallback) untouched by this refactor |

## NOT RUN
Full database-backed suite against a live test DB, `prisma migrate deploy`, browser UI,
signup/login flow, manual insurer creation, claim creation, document upload/analysis,
Gemini live session, Twilio call, transcript persistence.

## Credentials (in `.env`, never in chat or Git)
`DATABASE_URL`, `TEST_DATABASE_URL` (name ends `_test`), `JWT_SECRET`, `GEMINI_API_KEY`, `GEMINI_LIVE_MODEL`,
`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, `TWILIO_ALLOWED_NUMBERS`, `TWILIO_OWNER_NUMBER`, `PUBLIC_BASE_URL`.
Leave `GEMINI_LIVE_LANGUAGE_CODE` unset.

## Commands (Node 22, pnpm 9.10, Docker)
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

## Known limits
- Menu keys are a fixed, pre-typed sequence sent before consent; the AI cannot hear the menu.
- `@google/genai` stays at 1.52.0. Test an upgrade separately with your key.
- Odia consent wording is played in English.
- `start-all.sh` still expects Homebrew PostgreSQL.
