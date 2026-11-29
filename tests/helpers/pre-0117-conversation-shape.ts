import type postgres from "postgres";

/**
 * Rebuilds, inside a caller's transaction, what 0117 removes: the legacy import
 * columns with their indexes and checks, the two-value origin with its old
 * default, and a stand-in native_live_provider_session_entries. Definitions are
 * those 0116 left in place.
 */
export async function restorePre0117Shape(tx: postgres.TransactionSql): Promise<void> {
  await tx.unsafe(`ALTER TABLE "conversations"
    ADD COLUMN "provider" varchar(32), ADD COLUMN "source_conversation_id" text,
    ADD COLUMN "source_created_at" timestamp with time zone, ADD COLUMN "source_updated_at" timestamp with time zone,
    ADD COLUMN "current_leaf_source_node_id" text, ADD COLUMN "source_fingerprint" varchar(64),
    ALTER COLUMN "origin" SET DEFAULT 'legacy_import',
    DROP CONSTRAINT "conversations_origin_allowed",
    ADD CONSTRAINT "conversations_origin_allowed" CHECK ("conversations"."origin" IN ('legacy_import', 'native_live')),
    ADD CONSTRAINT "conversations_origin_provenance_consistency" CHECK (
      ("conversations"."origin" = 'legacy_import' AND "conversations"."provider" IS NOT NULL
        AND "conversations"."source_conversation_id" IS NOT NULL AND "conversations"."source_fingerprint" IS NOT NULL)
      OR ("conversations"."origin" = 'native_live' AND "conversations"."provider" IS NULL
        AND "conversations"."source_conversation_id" IS NULL AND "conversations"."source_fingerprint" IS NULL)),
    ADD CONSTRAINT "conversations_provider_allowed" CHECK ("conversations"."provider" IS NULL OR "conversations"."provider" IN ('chatgpt', 'claude')),
    ADD CONSTRAINT "conversations_source_id_not_blank" CHECK (char_length(btrim("conversations"."source_conversation_id")) > 0),
    ADD CONSTRAINT "conversations_fingerprint_format" CHECK ("conversations"."source_fingerprint" ~ '^[0-9a-f]{64}$')`);
  await tx.unsafe(`CREATE UNIQUE INDEX "conversations_user_provider_source_uidx" ON "conversations" ("user_id","provider","source_conversation_id")`);
  await tx.unsafe(`CREATE INDEX "conversations_user_provider_updated_idx" ON "conversations" ("user_id","provider","source_updated_at" DESC,"id" DESC)`);
  await tx.unsafe(`ALTER TABLE "conversation_messages"
    ADD COLUMN "source_node_id" text, ADD COLUMN "source_message_id" text, ADD COLUMN "parent_source_node_id" text,
    ADD COLUMN "source_created_at" timestamp with time zone, ADD COLUMN "source_updated_at" timestamp with time zone,
    ADD COLUMN "source_fingerprint" varchar(64),
    ADD CONSTRAINT "conversation_messages_source_node_not_blank" CHECK (char_length(btrim("conversation_messages"."source_node_id")) > 0),
    ADD CONSTRAINT "conversation_messages_provenance_consistency" CHECK (
      ("conversation_messages"."source_node_id" IS NULL AND "conversation_messages"."parent_source_node_id" IS NULL
        AND "conversation_messages"."source_fingerprint" IS NULL)
      OR ("conversation_messages"."source_node_id" IS NOT NULL AND "conversation_messages"."source_fingerprint" IS NOT NULL)),
    ADD CONSTRAINT "conversation_messages_fingerprint_format" CHECK ("conversation_messages"."source_fingerprint" ~ '^[0-9a-f]{64}$')`);
  await tx.unsafe(`CREATE UNIQUE INDEX "conversation_messages_conversation_node_uidx" ON "conversation_messages" ("conversation_id","source_node_id")`);
  await tx.unsafe(`CREATE UNIQUE INDEX "conversation_messages_conversation_source_message_uidx" ON "conversation_messages" ("conversation_id","source_message_id") WHERE "source_message_id" IS NOT NULL`);
  await tx.unsafe(`CREATE INDEX "conversation_messages_user_source_created_idx" ON "conversation_messages" ("user_id","source_created_at","id")`);
  await tx.unsafe(`CREATE TABLE "public"."native_live_provider_session_entries" ("id" bigserial PRIMARY KEY)`);
}
