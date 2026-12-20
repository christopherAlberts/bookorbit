ALTER TABLE "users" ADD COLUMN "private_library_password_hash" varchar(255);--> statement-breakpoint
ALTER TABLE "libraries" ADD COLUMN "password_protected" boolean DEFAULT false NOT NULL;