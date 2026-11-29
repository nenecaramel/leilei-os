-- Nothing imports native history any more, and code stopped naming these columns
-- and native_live_provider_session_entries in the release before this one. They
-- are dropped only while every value is empty: one value anywhere stops the whole
-- migration, and nothing changes. The migration log prints only the SQLSTATE:
-- LE031 conversations legacy columns, LE032 conversation_messages legacy columns,
-- LE033 a conversation whose origin is not native_live,
-- LE034 native_live_provider_session_entries has rows. No CASCADE.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
LOCK TABLE "public"."conversations", "public"."conversation_messages", "public"."native_live_provider_session_entries" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "public"."conversations" WHERE "provider" IS NOT NULL
      OR "source_conversation_id" IS NOT NULL OR "source_created_at" IS NOT NULL
      OR "source_updated_at" IS NOT NULL OR "current_leaf_source_node_id" IS NOT NULL
      OR "source_fingerprint" IS NOT NULL) THEN
    RAISE EXCEPTION 'LEGACY_COLUMN_NOT_EMPTY: conversations' USING ERRCODE = 'LE031';
  END IF;
  IF EXISTS (SELECT 1 FROM "public"."conversation_messages" WHERE "source_node_id" IS NOT NULL
      OR "source_message_id" IS NOT NULL OR "parent_source_node_id" IS NOT NULL
      OR "source_created_at" IS NOT NULL OR "source_updated_at" IS NOT NULL
      OR "source_fingerprint" IS NOT NULL) THEN
    RAISE EXCEPTION 'LEGACY_COLUMN_NOT_EMPTY: conversation_messages' USING ERRCODE = 'LE032';
  END IF;
  IF EXISTS (SELECT 1 FROM "public"."conversations" WHERE "origin" <> 'native_live') THEN
    RAISE EXCEPTION 'LEGACY_ORIGIN_PRESENT: conversations' USING ERRCODE = 'LE033';
  END IF;
  IF EXISTS (SELECT 1 FROM "public"."native_live_provider_session_entries") THEN
    RAISE EXCEPTION 'UNUSED_TABLE_NOT_EMPTY: native_live_provider_session_entries' USING ERRCODE = 'LE034';
  END IF;
END $$;--> statement-breakpoint
DROP INDEX "public"."conversations_user_provider_source_uidx";--> statement-breakpoint
DROP INDEX "public"."conversations_user_provider_updated_idx";--> statement-breakpoint
ALTER TABLE "conversations"
  DROP CONSTRAINT "conversations_origin_provenance_consistency",
  DROP CONSTRAINT "conversations_provider_allowed",
  DROP CONSTRAINT "conversations_source_id_not_blank",
  DROP CONSTRAINT "conversations_fingerprint_format",
  DROP CONSTRAINT "conversations_origin_allowed",
  DROP COLUMN "provider",
  DROP COLUMN "source_conversation_id",
  DROP COLUMN "source_created_at",
  DROP COLUMN "source_updated_at",
  DROP COLUMN "current_leaf_source_node_id",
  DROP COLUMN "source_fingerprint",
  ALTER COLUMN "origin" SET DEFAULT 'native_live',
  ADD CONSTRAINT "conversations_origin_allowed" CHECK ("conversations"."origin" = 'native_live');--> statement-breakpoint
DROP INDEX "public"."conversation_messages_conversation_node_uidx";--> statement-breakpoint
DROP INDEX "public"."conversation_messages_conversation_source_message_uidx";--> statement-breakpoint
DROP INDEX "public"."conversation_messages_user_source_created_idx";--> statement-breakpoint
ALTER TABLE "conversation_messages"
  DROP CONSTRAINT "conversation_messages_source_node_not_blank",
  DROP CONSTRAINT "conversation_messages_provenance_consistency",
  DROP CONSTRAINT "conversation_messages_fingerprint_format",
  DROP COLUMN "source_node_id",
  DROP COLUMN "source_message_id",
  DROP COLUMN "parent_source_node_id",
  DROP COLUMN "source_created_at",
  DROP COLUMN "source_updated_at",
  DROP COLUMN "source_fingerprint";--> statement-breakpoint
DROP TABLE "public"."native_live_provider_session_entries";
