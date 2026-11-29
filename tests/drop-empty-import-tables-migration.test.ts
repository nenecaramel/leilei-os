import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { getTableName, is, Table } from "drizzle-orm";
import postgres from "postgres";
import * as schema from "../src/database/schema.js";
import { restorePre0117Shape } from "./helpers/pre-0117-conversation-shape.js";

const MIGRATION = readFileSync(new URL("../drizzle/0116_drop_empty_import_tables.sql", import.meta.url), "utf8");
// 0117 later drops the legacy columns 0116 still relies on; the test rebuilds them first.
const NEXT = readFileSync(new URL("../drizzle/0117_drop_legacy_import_columns.sql", import.meta.url), "utf8");
const TABLES = ["conversation_import_runs", "conversation_import_sources"];
const COLUMNS = ["first_seen_import_id", "last_seen_import_id"];
const LIVE = ["conversations", "conversation_messages"];

test("the schema no longer declares the import tables or their columns", () => {
  const tables = Object.values(schema).filter(value => is(value, Table)) as Table[];
  const names = new Set(tables.map(table => getTableName(table)));
  assert.ok(names.has("conversations"));
  assert.deepEqual(TABLES.filter(table => names.has(table)), []);
  for (const column of Object.values(schema.conversations).concat(Object.values(schema.conversationMessages))) {
    assert.ok(!COLUMNS.includes((column as {name?: string}).name ?? ""));
  }
});

// The pre-0116 shape, as 0046 left it, rebuilt inside a transaction that always rolls back.
const restoreOldShape = async (tx: postgres.TransactionSql) => {
  await tx.unsafe(`CREATE TABLE public.conversation_import_sources (id uuid NOT NULL, user_id uuid NOT NULL, UNIQUE (id, user_id))`);
  await tx.unsafe(`CREATE TABLE public.conversation_import_runs (id uuid NOT NULL, user_id uuid NOT NULL, source_id uuid, UNIQUE (id, user_id))`);
  for (const table of LIVE) {
    const short = table === "conversations" ? "conversations" : "conversation_messages";
    const check = table === "conversations" ? "conversations_origin_provenance_consistency" : "conversation_messages_provenance_consistency";
    await tx.unsafe(`ALTER TABLE "${table}" ADD COLUMN "first_seen_import_id" uuid, ADD COLUMN "last_seen_import_id" uuid,
      ADD CONSTRAINT "${short}_first_import_user_fk" FOREIGN KEY ("first_seen_import_id","user_id") REFERENCES "public"."conversation_import_runs"("id","user_id") ON DELETE restrict ON UPDATE cascade,
      ADD CONSTRAINT "${short}_last_import_user_fk" FOREIGN KEY ("last_seen_import_id","user_id") REFERENCES "public"."conversation_import_runs"("id","user_id") ON DELETE restrict ON UPDATE cascade,
      DROP CONSTRAINT "${check}"`);
  }
  await tx.unsafe(`ALTER TABLE "conversations" ADD CONSTRAINT "conversations_origin_provenance_consistency" CHECK (
    ("origin" = 'legacy_import' AND "provider" IS NOT NULL AND "source_conversation_id" IS NOT NULL AND "source_fingerprint" IS NOT NULL
      AND "first_seen_import_id" IS NOT NULL AND "last_seen_import_id" IS NOT NULL)
    OR ("origin" = 'native_live' AND "provider" IS NULL AND "source_conversation_id" IS NULL AND "source_fingerprint" IS NULL
      AND "first_seen_import_id" IS NULL AND "last_seen_import_id" IS NULL))`);
  await tx.unsafe(`ALTER TABLE "conversation_messages" ADD CONSTRAINT "conversation_messages_provenance_consistency" CHECK (
    ("source_node_id" IS NULL AND "parent_source_node_id" IS NULL AND "source_fingerprint" IS NULL
      AND "first_seen_import_id" IS NULL AND "last_seen_import_id" IS NULL)
    OR ("source_node_id" IS NOT NULL AND "source_fingerprint" IS NOT NULL
      AND "first_seen_import_id" IS NOT NULL AND "last_seen_import_id" IS NOT NULL))`);
};

test("0116 drops the import tables and columns only while nothing is in them",
  { skip: process.env.RUN_DROP_UNUSED_TABLES_MIGRATION_TEST !== "1" }, async () => {
    const url = process.env.DATABASE_URL!;
    assert.match(new URL(url).pathname, /test|scratch|ephemeral/);
    const db = postgres(url, { max: 1, onnotice: () => undefined });
    const rollback = new Error("rollback fixture");
    const shape = async (tx: postgres.TransactionSql | typeof db) => ({
      tables: (await tx`SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = 'public' ORDER BY tablename`).map(row => row.tablename),
      columns: (await tx`SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name IN ${db(LIVE)} ORDER BY table_name, ordinal_position`).map(row => ({...row})),
      constraints: (await tx`SELECT conrelid::regclass::text AS on_table, conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE connamespace = 'public'::regnamespace AND conrelid::regclass::text IN ${db(LIVE)} ORDER BY 1, 2`).map(row => ({...row})),
    });
    const applySql = async (tx: postgres.TransactionSql, text: string) => {
      for (const part of text.split("--> statement-breakpoint")) if (part.trim()) await tx.unsafe(part);
    };
    const apply = (tx: postgres.TransactionSql) => applySql(tx, MIGRATION);
    const run = (fill: ((tx: postgres.TransactionSql) => Promise<void>) | null, check: (tx: postgres.TransactionSql) => Promise<void>) =>
      db.begin(async tx => {
        await restorePre0117Shape(tx);
        await restoreOldShape(tx);
        if (fill) await fill(tx);
        await check(tx);
        throw rollback;
      }).catch(error => { if (error !== rollback) throw error; });
    try {
      const migrated = await shape(db);
      assert.ok(TABLES.every(table => !migrated.tables.includes(table)), "the test database is already migrated");

      // Empty: exactly the migrated shape comes back, and nothing else changes.
      await run(null, async tx => {
        assert.notDeepEqual(await shape(tx), migrated, "the old shape is really restored");
        await apply(tx);
        await applySql(tx, NEXT);
        assert.deepEqual(await shape(tx), migrated);
      });

      const user = randomUUID(), runId = randomUUID(), conversation = randomUUID();
      const addUser = (tx: postgres.TransactionSql) => tx`INSERT INTO users (id, email, display_name) VALUES (${user}, 'import-drop@example.test', 'fixture')`;
      const refusals: Array<[string, (tx: postgres.TransactionSql) => Promise<void>]> = [
        ["LE021", async tx => { await tx`INSERT INTO conversation_import_runs (id, user_id) VALUES (${runId}, ${randomUUID()})`; }],
        ["LE022", async tx => { await tx`INSERT INTO conversation_import_sources (id, user_id) VALUES (${randomUUID()}, ${randomUUID()})`; }],
        // The columns alone (their FKs set aside, since a value needs a run row).
        ["LE023", async tx => {
          await addUser(tx);
          await tx.unsafe(`ALTER TABLE conversations DROP CONSTRAINT conversations_first_import_user_fk, DROP CONSTRAINT conversations_origin_provenance_consistency`);
          await tx`INSERT INTO conversations (id, user_id, origin, first_seen_import_id) VALUES (${conversation}, ${user}, 'native_live', ${runId})`;
        }],
        ["LE024", async tx => {
          await addUser(tx);
          await tx`INSERT INTO conversations (id, user_id, origin) VALUES (${conversation}, ${user}, 'native_live')`;
          await tx.unsafe(`ALTER TABLE conversation_messages DROP CONSTRAINT conversation_messages_last_import_user_fk, DROP CONSTRAINT conversation_messages_provenance_consistency`);
          await tx`INSERT INTO conversation_messages (user_id, conversation_id, role, last_seen_import_id) VALUES (${user}, ${conversation}, 'user', ${runId})`;
        }],
      ];
      for (const [state, fill] of refusals) {
        await run(fill, async tx => {
          const before = await shape(tx);
          await assert.rejects(tx.savepoint(apply), (error: unknown) => (error as {code?: string}).code === state, state);
          assert.deepEqual(await shape(tx), before, `${state}: nothing changes`);
        });
      }
      assert.deepEqual(await shape(db), migrated);
    } finally { await db.end(); }
  });
