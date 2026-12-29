# ClaimMate

An AI-assisted health-insurance claim management platform. One policyholder
account manages claims, policies, insurer contacts, documents and call
transcripts; an AI voice agent (Gemini Live + Twilio) communicates with
insurers on the user's behalf, and a deterministic workflow engine tracks each
claim from intake to settlement, dispute or closure.

## Product model

- **User** — a policyholder account, created via Google sign-in. All end users
  are individuals; there is no business/service-provider role.
- **Platform admin** — a separate, privileged surface (`/admin/*`, gated by
  `requirePlatformAdmin`) for insurer directory management, integration
  configuration, benchmarks and platform operations. Admin actions are audit
  logged (`AdminAuditEvent`).
- **Insurer contacts** — records the user creates manually (name, phone, email,
  department). External insurers do **not** need ClaimMate accounts; they are
  reached through user-managed contacts, the voice agent, or integrations.
  These are stored as locally owned `Account` rows with `isService: true` so
  they stay distinguishable from login accounts (`isService: false`).
- **Claims** — the central unit. Each claim links an insurer contact, policy
  documents, AI analysis, a timeline of events, parties, evidence
  requirements, extracted facts, disputes/appeals, settlement valuations and
  calls. AI-proposed updates require human confirmation before they affect
  the workflow.

## Modules

```
ClaimMate
├── Policy Intelligence      — policy documents, clauses, coverage evaluation
├── Claim Intelligence       — claim record, AI analysis, copilot
├── Voice Communication      — Gemini Live + Twilio outbound calls, transcripts
├── Claim Resolution         — actions, reminders, coordination
├── Disputes and Appeals     — rejection analysis, settlement comparison,
│                              appeal drafting and versioning
├── Settlement Valuation     — expense matching, settlement calculator
├── Third-party Coordination — claim parties (hospital, TPA, doctor)
├── Insurer Integrations     — adapter framework (manual/voice/api/edi/sftp),
│                              status sync, document sync, eligibility
├── Workflow Engine          — versioned step definitions, SLA clocks,
│                              durable event outbox, deterministic transitions
└── Platform Administration  — insurer directory, integrations, benchmarks,
                               audit trail
```

### User-facing vs admin vs integration surfaces

- **User-facing claim features** — everything under `/claims/*` and the
  individual app routes (`/claims`, `/calls`, `/contacts`, readiness,
  disputes, valuation, workflow timeline).
- **Platform-admin operations** — `/admin/*` routes (integrations,
  insurers, benchmarks) protected by `requirePlatformAdmin`; every mutation
  writes an `AdminAuditEvent`.
- **Generic integration framework** — the `InsurerAdapter` contract and
  adapter registry (`manual`, `voice`, `api`, `edi`, `sftp`). Adapters
  declare capabilities explicitly; unsupported operations return an explicit
  `supported: false` result — never a simulated success.
- **Real insurer-specific integrations** — require partner documentation,
  credentials, a sandbox account and a provider-specific adapter. The generic
  `api` adapter is a framework, not proof of insurer connectivity.

## Architecture

- `artifacts/api-server` — Express + Prisma API.
- `artifacts/phone-agent` — React + Vite frontend (`IndividualApp`).
- `prisma/` — schema and migrations at the repo root.
- `lib/` — shared workspace libraries.

## Workflow engine

Claims follow versioned `WorkflowDefinition`s (reimbursement and cashless
have different step sequences; definitions are never mutated — new versions
are published). Events reach the engine through a durable
`WorkflowEventOutbox` written in the same transaction as the business change;
a worker applies them with row locking, retries and dead-lettering. Claim
status transitions are a separate deterministic state machine
(`workflowTransitions.ts`) that only accepts backend-derived sources — never
request bodies.

Key invariants:

- Only an **approved** pre-authorization advances a cashless claim to
  treatment; pending/rejected outcomes are recorded with a follow-up action.
- An insurer decision arriving before acknowledgement still completes both
  steps — receipt of a decision proves the claim was received.
- Rejected claims branch to dispute resolution, never to settlement;
  approved/partially-approved claims branch to settlement and skip dispute.
- `settlement.received` only marks a claim paid when `paymentConfirmed` is
  true; approval alone never means paid.
- Readiness document checks require verified evidence or source-verified
  facts — a filename or heuristic document type never passes.
- Financial reconciliation uses Decimal arithmetic with the currency's own
  minor-unit precision (e.g. JPY 0, INR/USD 2, KWD 3).

## Running Tests

Tests run against a real PostgreSQL database. All commands from the **repo root** unless noted.

1. Start the database: `docker-compose up -d postgres` (container `phone-agent-postgres`, port 5435)
2. Point at it (the name must end in `_test`):
   `export TEST_DATABASE_URL="postgresql://phoneagent:phoneagent_password@localhost:5435/phone_agent_test"`
3. Apply migrations to the test DB (the `prisma/` folder is at the repo root):
   `DATABASE_URL="$TEST_DATABASE_URL" npx prisma migrate deploy`
4. Check that the new schema landed:
   `docker exec phone-agent-postgres psql -U phoneagent -d phone_agent_test -c '\d "PushSubscription"' -c '\d "Call"'`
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
- `SECRET_MANAGER_BASE_URL` / `SECRET_MANAGER_TOKEN` - optional external secret
  manager for `sm://` credential references (env:NAME works without it)
