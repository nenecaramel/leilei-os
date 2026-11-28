-- The conversation import tables were last used by the retired ChatGPT/Claude
-- export import. Code stopped naming their four referencing columns in the
-- release before this one. Everything is dropped only while both tables are
-- empty and those columns hold no value: one row anywhere stops the whole
-- migration, and nothing changes. The migration log prints only the SQLSTATE:
-- LE021 conversation_import_runs, LE022 conversation_import_sources,
-- LE023 conversations, LE024 conversation_messages. No CASCADE.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
LOCK TABLE "public"."conversation_import_runs", "public"."conversation_import_sources", "public"."conversations", "public"."conversation_messages" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "public"."conversation_import_runs") THEN
    RAISE EXCEPTION 'UNUSED_TABLE_NOT_EMPTY: conversation_import_runs' USING ERRCODE = 'LE021';
  END IF;
  IF EXISTS (SELECT 1 FROM "public"."conversation_import_sources") THEN
    RAISE EXCEPTION 'UNUSED_TABLE_NOT_EMPTY: conversation_import_sources' USING ERRCODE = 'LE022';
  END IF;
  IF EXISTS (SELECT 1 FROM "public"."conversations"
      WHERE "first_seen_import_id" IS NOT NULL OR "last_seen_import_id" IS NOT NULL) THEN
    RAISE EXCEPTION 'IMPORT_COLUMN_NOT_EMPTY: conversations' USING ERRCODE = 'LE023';
  END IF;
  IF EXISTS (SELECT 1 FROM "public"."conversation_messages"
      WHERE "first_seen_import_id" IS NOT NULL OR "last_seen_import_id" IS NOT NULL) THEN
    RAISE EXCEPTION 'IMPORT_COLUMN_NOT_EMPTY: conversation_messages' USING ERRCODE = 'LE024';
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "conversations"
  DROP CONSTRAINT "conversations_first_import_user_fk",
  DROP CONSTRAINT "conversations_last_import_user_fk",
  DROP CONSTRAINT "conversations_origin_provenance_consistency",
  DROP COLUMN "first_seen_import_id",
  DROP COLUMN "last_seen_import_id",
  ADD CONSTRAINT "conversations_origin_provenance_consistency" CHECK (
    ("conversations"."origin" = 'legacy_import'
      AND "conversations"."provider" IS NOT NULL
      AND "conversations"."source_conversation_id" IS NOT NULL
      AND "conversations"."source_fingerprint" IS NOT NULL)
    OR
    ("conversations"."origin" = 'native_live'
      AND "conversations"."provider" IS NULL
      AND "conversations"."source_conversation_id" IS NULL
      AND "conversations"."source_fingerprint" IS NULL)
  );--> statement-breakpoint
ALTER TABLE "conversation_messages"
  DROP CONSTRAINT "conversation_messages_first_import_user_fk",
  DROP CONSTRAINT "conversation_messages_last_import_user_fk",
  DROP CONSTRAINT "conversation_messages_provenance_consistency",
  DROP COLUMN "first_seen_import_id",
  DROP COLUMN "last_seen_import_id",
  ADD CONSTRAINT "conversation_messages_provenance_consistency" CHECK (
    ("conversation_messages"."source_node_id" IS NULL
      AND "conversation_messages"."parent_source_node_id" IS NULL
      AND "conversation_messages"."source_fingerprint" IS NULL)
    OR
    ("conversation_messages"."source_node_id" IS NOT NULL
      AND "conversation_messages"."source_fingerprint" IS NOT NULL)
  );--> statement-breakpoint
DROP TABLE "public"."conversation_import_runs";--> statement-breakpoint
DROP TABLE "public"."conversation_import_sources";
