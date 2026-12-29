ALTER TABLE "reading_attempts" DROP CONSTRAINT "reading_attempts_origin_chk";--> statement-breakpoint
ALTER TABLE "reading_attempts" ADD CONSTRAINT "reading_attempts_origin_chk" CHECK ("reading_attempts"."origin" in ('manual', 'bookorbit', 'kobo', 'koreader', 'hardcover', 'migration', 'elsewhere'));--> statement-breakpoint
-- Existing Hardcover-imported completed reads become "Read elsewhere". external_provider stays hardcover.
UPDATE "reading_attempts"
SET "origin" = 'elsewhere'
WHERE "origin" = 'hardcover'
  AND "outcome" = 'completed'
  AND "deleted_at" IS NULL;--> statement-breakpoint
-- Legacy Hardcover status-pull ghosts (origin=manual, null finished_at, no sessions, synced read).
UPDATE "reading_attempts" AS "ra"
SET "origin" = 'elsewhere'
WHERE "ra"."origin" = 'manual'
  AND "ra"."outcome" = 'completed'
  AND "ra"."deleted_at" IS NULL
  AND EXISTS (
    SELECT 1
    FROM "user_book_status" AS "ubs"
    WHERE "ubs"."user_id" = "ra"."user_id"
      AND "ubs"."book_id" = "ra"."book_id"
      AND "ubs"."status" = 'read'
      AND "ubs"."finished_at" IS NULL
  )
  AND EXISTS (
    SELECT 1
    FROM "hardcover_book_state" AS "hbs"
    WHERE "hbs"."user_id" = "ra"."user_id"
      AND "hbs"."book_id" = "ra"."book_id"
      AND "hbs"."last_synced_status" = 'read'
  )
  AND NOT EXISTS (
    SELECT 1
    FROM "reading_sessions" AS "rs"
    WHERE "rs"."user_id" = "ra"."user_id"
      AND "rs"."book_id" = "ra"."book_id"
  );
