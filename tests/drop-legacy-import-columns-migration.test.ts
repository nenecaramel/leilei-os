import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { getTableName, is, Table } from "drizzle-orm";
import postgres from "postgres";
import * as schema from "../src/database/schema.js";
import { restorePre0117Shape } from "./helpers/pre-0117-conversation-shape.js";

const MIGRATION = readFileSync(new URL("../drizzle/0117_drop_legacy_import_columns.sql", import.meta.url), "utf8");
const LIVE = ["conversations", "conversation_messages"];
const DROPPED = {
  conversations: ["provider", "source_conversation_id", "source_created_at", "source_updated_at", "current_leaf_source_node_id", "source_fingerprint"],
  conversation_messages: ["source_node_id", "source_message_id", "parent_source_node_id", "source_created_at", "source_updated_at", "source_fingerprint"],
};

test("the schema no longer declares the legacy import columns or the session entries table", () => {
  const tables = Object.values(schema).filter(value => is(value, Table)) as Table[];
  assert.equal(tables.some(table => getTableName(table) === "native_live_provider_session_entries"), false);
  const names = (table: object) => Object.values(table).map(column => (column as {name?: string}).name);
  for (const column of DROPPED.conversations) assert.equal(names(schema.conversations).includes(column), false, column);
  for (const column of DROPPED.conversation_messages) assert.equal(names(schema.conversationMessages).includes(column), false, column);
});

test("0117 drops the legacy import columns and the entries table only while all of them are empty",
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
      indexes: (await tx`SELECT tablename, indexname, indexdef FROM pg_indexes
        WHERE schemaname = 'public' AND tablename IN ${db(LIVE)} ORDER BY 1, 2`).map(row => ({...row})),
    });
    const apply = async (tx: postgres.TransactionSql) => {
      for (const part of MIGRATION.split("--> statement-breakpoint")) if (part.trim()) await tx.unsafe(part);
    };
    const run = (fill: ((tx: postgres.TransactionSql) => Promise<void>) | null, check: (tx: postgres.TransactionSql) => Promise<void>) =>
      db.begin(async tx => {
        await restorePre0117Shape(tx);
        if (fill) await fill(tx);
        await check(tx);
        throw rollback;
      }).catch(error => { if (error !== rollback) throw error; });
    try {
      const migrated = await shape(db);
      assert.equal(migrated.tables.includes("native_live_provider_session_entries"), false, "the test database is already migrated");

      // Empty: exactly the migrated shape comes back.
      await run(null, async tx => {
        assert.notDeepEqual(await shape(tx), migrated, "the old shape is really restored");
        await apply(tx);
        assert.deepEqual(await shape(tx), migrated);
      });

      const user = randomUUID(), conversation = randomUUID();
      const addUser = (tx: postgres.TransactionSql) => tx`INSERT INTO users (id, email, display_name) VALUES (${user}, 'legacy-drop@example.test', 'fixture')`;
      const addConversation = (tx: postgres.TransactionSql) => tx`INSERT INTO conversations (id, user_id, origin) VALUES (${conversation}, ${user}, 'native_live')`;
      const refusals: Array<[string, (tx: postgres.TransactionSql) => Promise<void>]> = [
        // One legacy value is enough; the old provenance check is set aside so it can be stored.
        ["LE031", async tx => {
          await addUser(tx);
          await tx.unsafe(`ALTER TABLE conversations DROP CONSTRAINT conversations_origin_provenance_consistency`);
          await tx`INSERT INTO conversations (id, user_id, origin, source_created_at) VALUES (${conversation}, ${user}, 'native_live', now())`;
        }],
        ["LE032", async tx => {
          await addUser(tx); await addConversation(tx);
          await tx`INSERT INTO conversation_messages (user_id, conversation_id, role, source_updated_at) VALUES (${user}, ${conversation}, 'user', now())`;
        }],
        ["LE033", async tx => {
          await addUser(tx);
          await tx.unsafe(`ALTER TABLE conversations DROP CONSTRAINT conversations_origin_provenance_consistency`);
          await tx`INSERT INTO conversations (id, user_id, origin) VALUES (${conversation}, ${user}, 'legacy_import')`;
        }],
        ["LE034", async tx => { await tx`INSERT INTO native_live_provider_session_entries DEFAULT VALUES`; }],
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
