-- ExtractedFact.currency: ISO 4217 code for monetary facts (null when ambiguous)
ALTER TABLE "ExtractedFact" ADD COLUMN "currency" TEXT;
