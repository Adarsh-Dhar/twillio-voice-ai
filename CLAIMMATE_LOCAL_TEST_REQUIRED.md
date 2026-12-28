# Local testing required

Code-only work stops here. Everything below needs your machine, credentials or a phone.

## Latest run (Mac, 2026-12-28 — workflow/sync/readiness/integration fixes)

| Check | Result |
|---|---|
| `pnpm install --frozen-lockfile` | passed, lockfile up to date |
| `pnpm run db:generate` | passed (Prisma Client 6.19.3) |
| `pnpm exec prisma validate --schema prisma/schema.prisma` | passed |
| `pnpm run typecheck` | passed — libs + api-server + phone-agent, no errors |
| `pnpm run build` | passed — api-server bundle + phone-agent Vite build (1768 modules) |
| `pnpm --filter @workspace/api-server test` | **428 passed / 0 failed** (71 files, ~25s, `TEST_DATABASE_URL` → `phone_agent_test`) |

New regression coverage added this pass (all passing):

- `workflowEventOrdering.test.ts` — an `insurer.decision` arriving while `insurer_acknowledgement` is active completes acknowledgement AND decision in one transaction, activates the correct branch, and is not re-applied by a duplicate event; earlier stages are never skipped.
- `preauthOutcome.test.ts` + `callWorkflowConfirmation.test.ts` — only `approved` pre-authorization completes the cashless pre-auth step; `pending`/`rejected` are recorded on the timeline with a follow-up ClaimAction and never advance to treatment (engine guard + route guard).
- `rejectionBranch.test.ts` — approved/partially_approved → settlement (dispute skipped); rejected → dispute (settlement skipped); `claim.dispute_opened` completes dispute → resolution; `claim.closed` terminates from any active stage; `integration` is an allowed source for insurer decisions while untrusted sources are not.
- `insurerStatusSync.test.ts` — atomic sync: network call outside the transaction, single-transaction commit of reference + integration event + claim event + outbox; `decision` payload carried on `insurer.decision`; explicit `paid` → `settlement.received` with `paymentConfirmed: true` and no `insurer.decision`; `settled` → unknown; duplicate polls emit nothing; enqueue failure rolls back.
- `readinessDocumentVerification.test.ts` — filename-only and heuristic `documentType`-only documents stay `needs_review`; partial/failed extraction stays `needs_review`; verified evidence/facts linked to completed source files pass; uses the real `classifyDocument()`.
- `readinessCurrencyPrecision.test.ts` — JPY 0 / INR,USD 2 / KWD 3 decimals; invalid codes (AAA) rejected via ISO 4217 validation; excess precision → `needs_review`; 2% reconciliation threshold preserved.
- `integrationCredentialRotation.test.ts` — rotation revokes the old credential and creates the new one in one transaction; invalid/raw references and types rejected; rotate route returns metadata only and audits; create-time validation hardened (environment, capabilities, credential type, secret-like config keys).

## Historical run (Mac, 2026-12-28 — ClaimMate integration pass, superseded)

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

Regression coverage from that pass (still passing):

- `slaWorker.test.ts`, `workflowSLAWorker.test.ts` — breach notification + ClaimEvent + outbox rows commit atomically with the SLA breach; escalation prep only after commit
- `workflowRetry.test.ts` — `markFailed` uses the already-incremented `attempts`, `MAX_ATTEMPTS` exhaustion and backoff correct
- `workflowReadinessGate.test.ts` — readiness gate blocks advancement until a completed assessment exists
- `readinessFalsePositives.test.ts` — empty evidence checklist → `needs_review`; uploaded vs verified evidence kept separate; `payment_proof_expected` differs cashless vs reimbursement
- `readinessCurrency.test.ts` — Decimal-safe financial reconciliation, ISO 4217 currency on `ExtractedFact`, canonical totals only, missing/mismatched currency → `needs_review`
- `cashlessWorkflowEvents.test.ts` — cashless milestone → workflow event mapping
- `claimEvidenceWorkflowAtomicity.test.ts` — `evidence.all_verified` enqueued in the same transaction as the evidence update; outbox failure rolls back
- `adminIntegrations.test.ts` — `PATCH /admin/integrations/:id` rejects credential changes, smuggled secrets, invalid adapter/type/environment/capabilities; `GET /:id` never exposes credential references; audit recorded
- `adminBenchmarks.test.ts` — imports land `pending_review`; official approval requires sourceUrl/license/methodology; reject/retire audited

## Earlier run (Mac, 2026-12-28 — historical, superseded)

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
- Real insurer API connectivity (partner docs, sandbox account, provider adapter) — the generic `api` adapter is not proof of a working insurer integration; pre-authorization and EDI/SFTP remain unsupported
- Browser test of the admin integration edit/credential-rotation UI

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
9. Admin integrations: edit an integration's configuration via PATCH, rotate a credential reference (rotate the real secret in the secret manager first), confirm the old reference is revoked and never displayed.
10. Rejected claim: confirm the workflow enters the dispute branch (settlement skipped), open a dispute, then close the claim from the dispute stage.

## Known limits

- Menu keys are a fixed, pre-typed sequence sent before consent; the AI cannot hear the menu.
- `@google/genai` stays at 1.52.0. Test an upgrade separately with your key.
- Odia consent wording is played in English.
- `start-all.sh` still expects Homebrew PostgreSQL.
- Real insurer connectivity requires partner documentation, authorization, a sandbox account and a provider-specific adapter; the generic API adapter does not provide this.
