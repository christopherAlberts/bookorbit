-- Reverse an earlier draft of 0186 that rewrote completed Hardcover imports to origin='elsewhere'.
-- Imported rows keep origin='hardcover'; Read elsewhere is derived at read time. Manual picker
-- elsewhere rows (external_provider is null) and ghost rewrites stay elsewhere.
UPDATE "reading_attempts"
SET "origin" = 'hardcover'
WHERE "origin" = 'elsewhere'
  AND "external_provider" = 'hardcover'
  AND "outcome" = 'completed'
  AND "deleted_at" IS NULL;
