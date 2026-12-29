# Local testing required

Code-only work stops here. Everything below needs your machine, credentials or a phone.

## Latest run (Mac, 2026-12-29 — final guardrail patch)

All commands run from the repo root on this machine against `TEST_DATABASE_URL`
(`phone_agent_test` on localhost:5435). Every result below was executed.

| Check | Result |
|---|---|
| `pnpm run db:generate` + `prisma validate` | passed — schema valid |
| `DATABASE_URL="$TEST_DATABASE_URL" pnpm exec prisma migrate deploy` | passed — applied `20261229120000_claim_auto_coordination_approval` |
| `pnpm run typecheck` | passed — zero errors, api-server & phone-agent |
| `pnpm run build` | passed — api-server 7.0 MB bundle + phone-agent Vite (1768 modules) |
| `pnpm --filter @workspace/api-server test` | **523 passed / 0 failed / 0 skipped — 77 test files, ~30s** |

Final-guardrail patch (three correctness fixes):

1. **Auto coordination can no longer bypass owner approval** —
   `autoCoordinationEnabled()` is now opt-in (`CLAIM_AUTO_COORDINATION_ENABLED`
   must be `"true"`, plus `CLAIM_AUTO_COORDINATION_IN_TESTS` under vitest);
   `.env.example` default flipped to `false`. New persisted per-claim approval:
   `Claim.autoCoordinationApprovedAt` / `autoCoordinationApprovedBy`, granted
   or revoked via `GET/POST /claims/:claimId/coordination/auto-approval` and a
   toggle in the Coordination tab. `runCoordinationTick` only selects approved
   claims and calls `executeCoordinationPlan` with
   `requirePersistedApproval: true`. Approved copilot `coordinate_claim`
   actions remain a separate explicit approval path.
2. **Appeal deadlines are bound to the quotation** — `validateAppealDeadline`
   now requires the extracted date to be stated inside the supporting quote
   (`dateStatedInQuote`, ISO + unambiguous day-month-year/month-name formats;
   ambiguous mm/dd orderings deliberately excluded). A real on-page sentence
   paired with an invented date now yields `suggestedDeadlineAt` +
   `reason: "quote found in source but does not state the extracted date"`,
   never `deadlineAt`. Relative deadlines without a verified anchor date fall
   through to owner confirmation.
3. **Failed calls are no longer reported as executed** —
   `initiate_claim_call` in `claimToolExecutor.ts` returns `ok: false` with
   `Call not placed: <reason>` when `placeFollowUpCall` does not dial, so the
   pending action is recorded `failed` (or `needs_reconciliation` for
   ambiguous provider errors) instead of `executed`. The Copilot panel now
   shows the stored error on decided actions and toasts the real outcome.

New/updated tests: `autoEngagement.test.ts` (+3: env default-off, worker
per-claim approval gate, truthful call failure, date-binding unit cases),
`appealDeadlineSource.test.ts` (+1: on-page quote not stating the date).

Files changed in this patch:

- `src/services/coordination/{coordinationExecutor,coordinationWorker}.ts`
- `src/routes/claimCoordination.ts`
- `src/services/disputes/appealDeadline.ts`
- `src/services/copilot/claimToolExecutor.ts`
- `src/services/__tests__/{autoEngagement,appealDeadlineSource}.test.ts`
- `artifacts/phone-agent/.../copilot/ClaimCopilotPanel.tsx`,
  `.../coordination/CoordinationTab.tsx`
- `prisma/schema.prisma`, `prisma/schema.prod.prisma`,
  `prisma/migrations/20261229120000_claim_auto_coordination_approval/`,
  `.env.example`

## Previous run (Mac, 2026-12-29 — agent guardrails final verification)

All commands run from the repo root on this machine against `TEST_DATABASE_URL`
(`phone_agent_test` on localhost:5435). Every result below was executed.

| Check | Result |
|---|---|
| `pnpm run typecheck` | passed — strict `tsc --build` libs + `tsc --noEmit` api-server & phone-agent, zero errors |
| `pnpm exec prisma validate --schema prisma/schema.prisma` | passed — schema valid |
| `DATABASE_URL="$TEST_DATABASE_URL" pnpm exec prisma migrate deploy` | passed — 44 migrations, none pending (guardrails migration already applied) |
| `pnpm run build` | passed — Prisma Client 6.19.3, api-server esbuild bundle 7.0 MB, phone-agent Vite build (1768 modules); same known sourcemap warnings for `tooltip.tsx`/`label.tsx`, exit 0 |
| `pnpm --filter @workspace/api-server test` | **519 passed / 0 failed / 0 skipped — 77 test files, ~27s** (one transient `localhost:5435` connection blip mid-run; the affected file passes cleanly on re-run and the full suite re-run is fully green) |

Work completed in this pass (the four remaining engineering tasks):

1. **Copilot consequential-action approval** — `ClaimCopilotPendingAction`
   model + migration `20261229000000_claimmate_agent_guardrails`;
   `copilotPendingActions.ts` service (create/list/approve/reject with atomic
   pending→executing claim, expiry, idempotency keys, `needs_reconciliation`
   on ambiguous provider errors); approval endpoints under
   `/conversations/:conversationId/pending-actions`; `executeClaimTool`
   rejects consequential tools without an approved pending-action context;
   `ClaimCopilotPanel.tsx` approval cards.
   Tests: `copilotPendingActions.test.ts` (8), plus copilot cases in
   `autoEngagement.test.ts`.
2. **Email/SMS document-request delivery** — `ClaimParty.emailAllowed` /
   `smsAllowed`, `DocumentRequestDelivery` model,
   `documentRequestDelivery.ts` (Twilio SMS + Resend email, channel
   permission checks, masked recipients, provider IDs, no raw share tokens
   persisted), wired into `send_document_request` after approval.
   `CLAIM_DOCUMENT_DELIVERY_ENABLED` defaults off. Tests:
   `documentRequestDelivery.test.ts`.
3. **Source-verified appeal deadlines** — analyze route loads the selected
   `ContactFile` + `DocumentPage` text with page markers; validator returns
   `deadlineAt` only for verbatim page-verified quotes, otherwise
   `suggestedDeadlineAt` + proposed (non-active) action; new
   `deadlineVerificationStatus` / `deadlineSourcePage` /
   `deadlineSourceQuote` / `deadlineConfirmedBy` / `deadlineConfirmedAt`
   fields; `POST /:disputeId/deadline/confirm` for owner confirmation.
   Tests: `appealDeadlineSource.test.ts` (6, HTTP-level through the real
   routes with a mocked analyzer) + validator cases in `autoEngagement.test.ts`.
4. **Durable automatic calls** — `ClaimAutoCallAttempt` model; atomic
   budget reservation under a `SELECT ... FOR UPDATE` claim lock;
   request→reserve→initiate→queued/failed/unknown lifecycle; Twilio dial
   happens after commit; ambiguous timeouts become `unknown` (never
   redialled); stale `initiating` recovery; reminder worker enqueues the
   attempt inside the same transaction that advances the reminder;
   `CLAIM_AUTO_CALLS_ENABLED` now opt-in (default disabled, also disabled
   under vitest unless `CLAIM_AUTO_CALLS_IN_TESTS=true`).
   Tests: `autoCallReliability.test.ts` (11) + auto-call cases in
   `autoEngagement.test.ts`.

Fixes made during verification: a syntax error in `claimToolExecutor.ts`
(stray `;` breaking a ternary), `schema.prod.prisma` resynced to
`schema.prisma`, and three stale assertions in `copilotPendingActions.test.ts`.

Files changed/added in this pass:

- New: `src/services/copilot/copilotPendingActions.ts`,
  `src/services/coordination/documentRequestDelivery.ts`,
  `src/services/__tests__/copilotPendingActions.test.ts`,
  `src/services/__tests__/documentRequestDelivery.test.ts`,
  `src/services/__tests__/appealDeadlineSource.test.ts`,
  `src/services/__tests__/autoCallReliability.test.ts`,
  `prisma/migrations/20261229000000_claimmate_agent_guardrails/`
- Modified: `prisma/schema.prisma`, `prisma/schema.prod.prisma`,
  `.env.example`, `src/services/copilot/{claimCopilot,claimTools,claimToolExecutor,claimResponseFormatter}.ts`,
  `src/routes/{claimCopilot,claimDisputes,claimCoordination}.ts`,
  `src/services/coordination/{coordinationExecutor,documentRequests}.ts`,
  `src/services/disputes/appealDeadline.ts`,
  `src/services/parties/partyService.ts`,
  `src/services/actions/{autoCallService,claimReminderWorker}.ts`,
  `src/services/__tests__/autoEngagement.test.ts`,
  `artifacts/phone-agent/.../copilot/ClaimCopilotPanel.tsx`,
  `.../coordination/DocumentRequestList.tsx`,
  `.../tabs/{DisputesTab,PartiesTab}.tsx`

Still required externally before real-world use:

- `TWILIO_SMS_FROM_NUMBER` (SMS-capable number) for document-request SMS.
- `RESEND_API_KEY` + `RESEND_FROM_EMAIL` (verified sending domain) for email.
- `CLAIM_DOCUMENT_DELIVERY_ENABLED=true` and `CLAIM_AUTO_CALLS_ENABLED=true`
  only after sandbox testing — both default off.
- Real Gemini key for live copilot/dispute analysis (tests mock it).

Manual tests still outstanding: real SMS/email delivery to a sandbox
party, a real consented outbound call end-to-end, and insurer-partner
sandbox verification before claiming any insurer integration works.

## Previous run (Mac, 2026-12-29 — coverage currency correction)

| Check | Result |
|---|---|
| `pnpm run typecheck` | passed — strict `tsc --build` libs + `tsc --noEmit` api-server & phone-agent, zero errors |
| `pnpm run build` | passed — Prisma Client 6.19.3, api-server bundle 6.9 MB, phone-agent Vite build (1768 modules); Vite reported sourcemap-resolution warnings for `tooltip.tsx`/`label.tsx` but exited successfully |
| `pnpm --filter @workspace/api-server test` | **466 passed / 0 failed / 0 skipped — 72 test files, ~26s** |
| `cd artifacts/api-server && pnpm vitest run src/services/__tests__/coverageEvaluation.test.ts` | **23 passed / 0 failed** |

Coverage-evaluation correction verified in this run:

- `amountLimit` / `percentageLimit` accept JavaScript numbers, canonical numeric strings, and Decimal-like objects through their canonical `toString()` value; values are never routed through JavaScript `Number`.
- Monetary comparisons require an explicitly recorded valid ISO 4217 currency on the verified sourced financial fact and, for fixed amount limits, on the coverage rule. Policy currency is no longer inferred for claim amounts.
- Currency codes are checked against Node's `Intl.supportedValuesOf("currency")` ISO 4217 list; `AAA` and other unsupported codes produce `requires_review`.
- Financial facts are limited to canonical `claim_total` / `hospital_bill_total` keys (with the known extraction aliases normalized). Conflicting verified totals produce `requires_review` rather than an arbitrary choice.
- `deductible`, `co_payment`, and explicitly linked monetary facts use verified sourced amounts; unlinked `sub_limit` rules require `condition.amountFactKey` (or an equivalent explicit fact-key field) and otherwise return `requires_review` instead of substituting the claim total.
- Regression coverage includes Decimal amount/percentage limits, missing fact/rule currency, invalid `AAA`, USD-vs-INR mismatch, INR-vs-INR comparison, unlinked room-rent sub-limit, and explicitly linked component amount.

Files changed in this pass:

- `artifacts/api-server/src/services/policies/coverageEvaluation.ts`
- `artifacts/api-server/src/services/__tests__/coverageEvaluation.test.ts`
- `CLAIMMATE_LOCAL_TEST_REQUIRED.md` (this report)

## Verified staging-readiness run (Mac, 2026-12-29 — final verification pass)

All commands run from the repo root on this machine. Nothing below is
estimated — every result was executed.

| Check | Result |
|---|---|
| `pnpm install --frozen-lockfile` | passed — lockfile up to date, 7 workspace projects |
| `pnpm run db:generate` | passed — Prisma Client 6.19.3 |
| `pnpm exec prisma validate --schema prisma/schema.prisma` | passed — schema valid |
| `pnpm run typecheck` | passed — strict `tsc --build` libs + `tsc --noEmit` api-server & phone-agent, zero errors |
| `pnpm run build` | passed — api-server esbuild bundle (6.9 MB) + phone-agent Vite build (1768 modules) |
| `pnpm --filter @workspace/api-server test` | **459 passed / 0 failed / 0 skipped — 72 test files, ~19s** |
| Test DB isolation | confirmed — `vitest.setup.ts` throws unless `TEST_DATABASE_URL` is set and the DB name ends in `_test`, then overrides `DATABASE_URL`. Latest suite ran against `phone_agent_test` after `prisma migrate deploy` applied 9 pending migrations. |
| `DATABASE_URL="$TEST_DATABASE_URL" pnpm exec prisma migrate deploy` | passed — applied 9 pending migrations to `phone_agent_test` before the green suite run |
| `prisma migrate deploy` on disposable DB | **failed before fix, passes after** — see below |
| `prisma migrate diff` (migrated DB vs schema) | only diff: cosmetic index-name truncation (`PolicyDependency_..._depe` → `..._dependentCl_key`, Postgres 63-byte identifier limit). No structural drift. |

### Failure found and fixed: migration ordering

`prisma migrate deploy` on a **fresh** database failed at
`20261228000000_phase1_security_governance` with `relation
"CostBenchmarkDataset" does not exist`. Root cause: that migration ALTERs
`CostBenchmarkDataset` and `ExternalShare`, but both tables are only created
by the later-sorting `20261229_enterprise_phases_4_8`. On databases where the
tables already existed (dev, via earlier `db push`) it appeared to work.

Fix (no test weakened, no functionality removed):

- `prisma/migrations/20261228000000_phase1_security_governance/migration.sql`
  rewritten to no-op via `information_schema` guards + `IF NOT EXISTS` when the
  tables do not exist yet.
- New `prisma/migrations/20261231000001_phase1_security_governance_catchup/migration.sql`
  applies the same columns/indexes unconditionally-idempotent after the tables
  exist, so fresh deploys converge to the same schema.
- `migrate deploy` verified on: fresh disposable DB (43 migrations clean),
  dev DB (`phone_agent`, catchup applied as no-op), rebuilt test DB
  (`phone_agent_test`, full suite re-run green).

### Files changed this pass

- `prisma/migrations/20261228000000_phase1_security_governance/migration.sql` (guarded)
- `prisma/migrations/20261231000001_phase1_security_governance_catchup/migration.sql` (new)
- `artifacts/api-server/src/services/policies/coverageEvaluation.ts` (verified-fact/rule gating)
- `artifacts/api-server/src/services/__tests__/coverageEvaluation.test.ts` (verification regression tests)
- `README.md` (test-DB container name drift: `postgres-test` → `postgres`)
- `STAGING.md` (new — staging env, secrets inventory, migration/startup/health/deploy/rollback, integration readiness)
- `CLAIMMATE_LOCAL_TEST_REQUIRED.md` (this report)

### Phase 3 — browser testing: BLOCKED, documented

No Playwright/Puppeteer/Cypress dependency or e2e harness exists anywhere in
the workspace (`package.json` files and `pnpm-lock.yaml` checked). The
assignment says not to introduce a large new testing framework, and end-to-end
browser flows additionally require a running API + frontend + Google OAuth
sign-in + seeded claim data. Per instructions, the precise blocker: **no
browser-test infrastructure and no test-auth path exist in the repo**. The
three claim journeys (reimbursement, cashless, rejected/dispute) are covered
at the API/workflow level by the passing suite
(`rejectionBranch`, `preauthOutcome`, `workflowEventOrdering`,
`cashlessWorkflowEvents`, `settlementDispute`, `claimEvidenceWorkflowAtomicity`,
`externalSharing`, `externalDocumentUpload` tests), but the rendered UI has
not been exercised end-to-end. Manual acceptance of the three scenarios on a
staging deployment is still required.

### Phase 5 — integration readiness (see STAGING.md §7)

- Gemini: `GEMINI_API_KEY`, `GEMINI_LIVE_MODEL` (+ optional `GEMINI_TEXT_*`).
- Twilio: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`,
  `PUBLIC_BASE_URL`, `TWILIO_ALLOWED_NUMBERS`, `TWILIO_OWNER_NUMBER`.
  Webhooks: `POST /api/twilio/consent`, `POST /api/twilio/status`,
  `WSS /media/twilio` — all HMAC-signature verified.
- Insurer adapters: `manual` and `voice` are honest partial adapters;
  `api` needs partner `baseUrl`+credentials+`INSURER_API_ALLOWED_HOSTS`;
  `edi`/`sftp` are placeholders returning `supported:false` — **not**
  functional integrations.
- `PUBLIC_WS_URL` is declared in `render.yaml` but is not read by any source
  file — dead config, harmless.

### Phase 6 — security review (spot-check, not certification)

Verified in source: JWT required at startup (no default secret); Google OAuth
state cookie + httpOnly/secure/sameSite flags; all `/admin/*` routes behind
`requirePlatformAdmin` env allowlist (no self-grant path); Twilio webhook
HMAC-SHA1 signature validation with `timingSafeEqual`; API adapter SSRF guards
(https-only, host allowlist, no redirects, response size cap); multer 5 MB cap
+ extension/MIME allowlist, files stored as DB `Bytes` (no path traversal);
claim ownership isolation and workflow authorization covered by dedicated
tests; `TEST_MODE` boot guard refuses production. No demonstrable source-level
vulnerability found in this pass; this is not a formal security audit.

### Still required from you (human tasks)

1. Provision staging DB + secrets, set `PLATFORM_ADMIN_ACCOUNT_IDS`.
2. Manual acceptance of the 3 claim journeys on staging UI.
3. Gemini + Twilio credentials and one supervised test call.
4. First real insurer/TPA partner (docs, sandbox, credentials) before any
   provider adapter work.
5. Privacy/regulatory decisions and pilot approval — code verification is not
   a compliance certification.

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
