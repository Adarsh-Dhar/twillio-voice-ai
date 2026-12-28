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

## Already run (Mac, 2026-12-28, live Postgres on :5435 — ClaimMate integration pass)
| Check | Result |
|---|---|
| `pnpm exec prisma validate --schema prisma/schema.prisma` | passed |
| `pnpm exec prisma migrate deploy` (dev DB) | passed — incl. `20261231_extracted_fact_currency` (`ExtractedFact.currency` TEXT, nullable; existing rows preserved) |
| `pnpm exec prisma db push` (test DB `phone_agent_test`) | passed — test DB had no `_prisma_migrations` history, schema synced directly |
| `pnpm --filter @workspace/api-server typecheck` | passed, no errors |
| `pnpm --filter @workspace/api-server build` | passed (esbuild bundle) |
| `pnpm --filter @workspace/phone-agent typecheck` | passed, no errors |
| `pnpm --filter @workspace/phone-agent build` | passed (Vite, 1768 modules) |
| `pnpm --filter @workspace/api-server test` | **368 passed / 0 failed** (65 files, ~26s) |

New regression coverage added this pass (all passing):
- `slaWorker.test.ts`, `workflowSLAWorker.test.ts` — breach notification + ClaimEvent + outbox rows commit atomically with the SLA breach; escalation prep only after commit
- `workflowRetry.test.ts` — `markFailed` uses the already-incremented `attempts`, `MAX_ATTEMPTS` exhaustion and backoff correct
- `workflowReadinessGate.test.ts` — readiness gate blocks advancement until a completed assessment exists
- `readinessFalsePositives.test.ts` — empty evidence checklist → `needs_review`; uploaded vs verified evidence kept separate; `payment_proof_expected` differs cashless vs reimbursement; no filename matching counts as verified
- `readinessCurrency.test.ts` — Decimal-safe financial reconciliation, ISO 4217 currency on `ExtractedFact`, canonical totals only (no line-item comparison), missing/mismatched currency → `needs_review`
- `cashlessWorkflowEvents.test.ts` — cashless milestone → workflow event mapping
- `claimEvidenceWorkflowAtomicity.test.ts` — `evidence.all_verified` enqueued in the same transaction as the evidence update; outbox failure rolls back
- `callWorkflowConfirmation.test.ts` — confirmed call milestones emit `insurer.decision` / `insurer.acknowledged` / `settlement.received` / `preauth.received` / `treatment.completed` with deterministic idempotency keys; AI proposals alone never emit; non-insurer calls cannot emit insurer events
- `adminIntegrations.test.ts` — `PATCH /admin/integrations/:id` rejects credential changes, smuggled secrets, invalid adapter/type/environment/capabilities; `GET /:id` never exposes credential references; audit recorded
- `adminBenchmarks.test.ts` — imports land `pending_review`; official approval requires sourceUrl/license/methodology; reject/retire audited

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
