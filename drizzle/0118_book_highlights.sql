CREATE TABLE "book_highlights" (
	"user_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"book_id" uuid NOT NULL,
	"book_title" text NOT NULL,
	"book_author" text NOT NULL,
	"content" text NOT NULL,
	"place" text,
	"color" varchar(16) NOT NULL,
	"highlighted_at" timestamp with time zone NOT NULL,
	"removed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "book_highlights_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "book_highlights_content_not_blank" CHECK (char_length(btrim("book_highlights"."content")) > 0)
);
--> statement-breakpoint
CREATE TABLE "book_highlight_notes" (
	"user_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"highlight_id" uuid NOT NULL,
	"author" "content_author" NOT NULL,
	"content" text NOT NULL,
	"noted_at" timestamp with time zone NOT NULL,
	"delivered_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "book_highlight_notes_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "book_highlight_notes_content_not_blank" CHECK (char_length(btrim("book_highlight_notes"."content")) > 0)
);
--> statement-breakpoint
ALTER TABLE "book_highlights" ADD CONSTRAINT "book_highlights_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE cascade;
--> statement-breakpoint
ALTER TABLE "book_highlight_notes" ADD CONSTRAINT "book_highlight_notes_highlight_fk" FOREIGN KEY ("user_id","highlight_id") REFERENCES "public"."book_highlights"("user_id","id") ON DELETE cascade ON UPDATE cascade;
--> statement-breakpoint
CREATE INDEX "book_highlights_user_highlighted_idx" ON "book_highlights" USING btree ("user_id","highlighted_at" DESC NULLS LAST,"id");
--> statement-breakpoint
CREATE INDEX "book_highlight_notes_highlight_idx" ON "book_highlight_notes" USING btree ("user_id","highlight_id","noted_at");
--> statement-breakpoint
ALTER TABLE "mcp_write_idempotency" DROP CONSTRAINT "mcp_write_idempotency_tool_allowed";
--> statement-breakpoint
ALTER TABLE "mcp_write_idempotency" ADD CONSTRAINT "mcp_write_idempotency_tool_allowed" CHECK ("mcp_write_idempotency"."tool_name" IN ('write_memory', 'write_diary', 'toy_set', 'toy_stop', 'write_todo_paper', 'append_todo_entry', 'update_todo_entry', 'delete_todo_entry', 'create_universe_node', 'create_universe_relation', 'add_diary_comment', 'add_highlight_note'));
--> statement-breakpoint
ALTER TABLE "mcp_write_idempotency" DROP CONSTRAINT "mcp_write_idempotency_resource_type_allowed";
--> statement-breakpoint
ALTER TABLE "mcp_write_idempotency" ADD CONSTRAINT "mcp_write_idempotency_resource_type_allowed" CHECK ("mcp_write_idempotency"."resource_type" IN ('mind_state', 'diary_entry', 'toy_command', 'todo_paper', 'todo_entry', 'universe_node', 'universe_relation', 'diary_comment', 'highlight_note'));
