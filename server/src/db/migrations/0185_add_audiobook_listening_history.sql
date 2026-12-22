CREATE TABLE "audiobook_listening_history" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"book_id" integer NOT NULL,
	"current_file_id" integer,
	"asset_id" varchar(64) NOT NULL,
	"position_seconds" real DEFAULT 0 NOT NULL,
	"absolute_position_seconds" real DEFAULT 0 NOT NULL,
	"percentage" real DEFAULT 0 NOT NULL,
	"chapter_title" varchar(500),
	"event_type" varchar(20) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "alh_percentage_range_chk" CHECK ("audiobook_listening_history"."percentage" >= 0 and "audiobook_listening_history"."percentage" <= 100),
	CONSTRAINT "alh_position_seconds_nonnegative_chk" CHECK ("audiobook_listening_history"."position_seconds" >= 0),
	CONSTRAINT "alh_absolute_position_seconds_nonnegative_chk" CHECK ("audiobook_listening_history"."absolute_position_seconds" >= 0),
	CONSTRAINT "alh_event_type_chk" CHECK ("audiobook_listening_history"."event_type" in ('started', 'paused', 'before_seek', 'checkpoint'))
);
--> statement-breakpoint
ALTER TABLE "audiobook_listening_history" ADD CONSTRAINT "audiobook_listening_history_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audiobook_listening_history" ADD CONSTRAINT "audiobook_listening_history_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audiobook_listening_history" ADD CONSTRAINT "audiobook_listening_history_current_file_id_book_files_id_fk" FOREIGN KEY ("current_file_id") REFERENCES "public"."book_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "alh_user_book_created_idx" ON "audiobook_listening_history" USING btree ("user_id","book_id","created_at");--> statement-breakpoint
CREATE INDEX "alh_book_id_idx" ON "audiobook_listening_history" USING btree ("book_id");--> statement-breakpoint
CREATE INDEX "alh_current_file_id_idx" ON "audiobook_listening_history" USING btree ("current_file_id");