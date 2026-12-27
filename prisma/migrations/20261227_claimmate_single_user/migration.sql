-- ClaimMate is a single-user product: every login account is an individual
-- policyholder. Existing accounts that went through the old role picker may
-- have isService = true; reset ONLY top-level login accounts (ownerId IS NULL).
--
-- IMPORTANT: do NOT touch rows with ownerId set — those are locally owned
-- contact records (e.g. insurers the user added manually), which legitimately
-- carry isService = true and are referenced by claims via contactId.
--
-- Run only after a database backup:
--   UPDATE "Account" SET "isService" = false WHERE "ownerId" IS NULL;

UPDATE "Account"
SET "isService" = false
WHERE "ownerId" IS NULL;
