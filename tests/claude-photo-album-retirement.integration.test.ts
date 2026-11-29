import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

const enabled = process.env.RUN_ALBUM_RETIREMENT_DATABASE_TEST === "1";
const root = resolve(new URL("..", import.meta.url).pathname);
const migrationsFolder = resolve(root, "drizzle");
const journal = JSON.parse(readFileSync(resolve(migrationsFolder, "meta/_journal.json"), "utf8"));
const head = journal.entries.at(-1);
const retirementIndex = journal.entries.findIndex((entry: { tag: string }) => entry.tag === "0105_retire_claude_photo_album");
const retirement = journal.entries[retirementIndex];
const previous = journal.entries[retirementIndex - 1];

async function withDatabase(run: (sql: ReturnType<typeof postgres>, url: string) => Promise<void>) {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname), "local Postgres only");
  assert.match(url.pathname, /test|regression|ephemeral/);
  assert.notEqual(process.env.NODE_ENV, "production");
  assert.notEqual(process.env.RAILWAY_ENVIRONMENT_NAME, "production");
  const admin = postgres(url.toString(), { max: 1 });
  const name = `album_retirement_test_${randomUUID().replaceAll("-", "")}`;
  await admin.unsafe(`CREATE DATABASE "${name}"`);
  url.pathname = `/${name}`;
  const sql = postgres(url.toString(), { max: 1 });
  try { await run(sql, url.toString()); }
  finally {
    await sql.end();
    await admin.unsafe(`DROP DATABASE "${name}"`);
    await admin.end();
  }
}

function officialRunner(url: string) {
  const env = { ...process.env, DATABASE_URL: url };
  delete env.RAILWAY_ENVIRONMENT_ID;
  execFileSync(process.execPath, ["--import", "tsx", "src/database/migrate.ts"], {
    cwd: root, env, stdio: "pipe", timeout: 60_000,
  });
}

async function assertRetired(sql: ReturnType<typeof postgres>) {
  const [row] = await sql`select to_regclass('public.claude_album_photos') as album`;
  assert.equal(row.album, null);
  const artifacts = await sql`select count(*)::int as count from pg_class
    where relnamespace = 'public'::regnamespace and relname like 'claude_album_photos%'`;
  assert.equal(artifacts[0].count, 0, "dedicated indexes are removed with the table");
}

const DROPPED_LATER = ["first_seen_import_id", "last_seen_import_id", "provider", "source_conversation_id",
  "source_created_at", "source_updated_at", "current_leaf_source_node_id", "source_fingerprint", "source_node_id",
  "source_message_id", "parent_source_node_id"];

// Pass the earlier snapshot to ignore tables that later migrations add.
async function snapshot(sql: ReturnType<typeof postgres>, only?: Record<string, unknown>) {
  const tables = (await sql`select tablename from pg_tables where schemaname = 'public'
    and tablename not in ('claude_album_photos', 'leilei_schema_migrations') order by tablename`)
    .filter(({ tablename }) => !only || tablename in only);
  const result: Record<string, unknown> = {};
  for (const { tablename } of tables) {
    // 0116 and 0117 drop these always-empty columns; every other value must stay identical.
    const rows = await sql.unsafe(`select (to_jsonb(t) - ${DROPPED_LATER.map(column => `'${column}'`).join(" - ")})::text as row
      from public."${tablename}" t order by 1`);
    result[tablename] = rows.map(row => row.row);
  }
  return result;
}

// Later migrations (0114-0116) drop tables, but only empty ones: compare the tables that
// remain, and require every vanished one to have been empty.
function survivors(before: Record<string, unknown>, after: Record<string, unknown>) {
  const gone = Object.keys(before).filter(table => !(table in after));
  assert.deepEqual(gone.filter(table => (before[table] as unknown[]).length > 0), [], "only empty tables were dropped");
  return Object.fromEntries(Object.entries(before).filter(([table]) => table in after));
}

test("album retirement fresh DB discovers one 0104 then 0105 and bootstraps the official ledger", { skip: !enabled }, async () => {
  assert.equal(previous.tag, "0104_claude_code_recall_receipts");
  assert.equal(retirement.tag, "0105_retire_claude_photo_album");
  assert.ok(retirement.when > previous.when);
  assert.equal(journal.entries.filter((entry: { tag: string }) => entry.tag.startsWith("0104_")).length, 1);
  await withDatabase(async (sql, url) => {
    await migrate(drizzle(sql), { migrationsFolder });
    await assertRetired(sql);
    const before = await snapshot(sql);
    officialRunner(url);
    officialRunner(url);
    assert.deepEqual(await snapshot(sql), before);
    const rows = await sql`select created_at::text as created_at from public.leilei_schema_migrations`;
    assert.deepEqual(rows.map(row => row.created_at), [String(head.when)]);
  });
});

test("album retirement upgrades populated 0104 through the official runner without changing any other row", { skip: !enabled }, async () => {
  const folder = mkdtempSync(resolve(tmpdir(), "album-retirement-migrations-"));
  try {
    cpSync(migrationsFolder, folder, { recursive: true });
    writeFileSync(resolve(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.slice(0, retirementIndex) }));
    await withDatabase(async (sql, url) => {
      await migrate(drizzle(sql), { migrationsFolder: folder });
      const user = randomUUID(), attachment = randomUUID(), message = randomUUID();
      const conversation = randomUUID();
      await sql`insert into users(id,email,display_name) values (${user}, 'album-retirement@example.test', 'retirement fixture')`;
      // A native conversation: 0116 refuses to run while the import tables hold rows.
      await sql`insert into conversations (id,user_id,origin) values (${conversation},${user},'native_live')`;
      await sql`insert into conversation_messages (id,user_id,conversation_id,role,display_text)
        values (${message},${user},${conversation},'user','preserve source message')`;
      await sql`insert into native_live_chat_attachments
        (id,user_id,object_key,filename,mime_type,size_bytes,sha256,kind,expires_at,content)
        values (${attachment},${user},'retirement-test/shared-attachment','source.jpg','image/jpeg',1,${"a".repeat(64)},'image',now()+interval '1 day',decode('ff','hex'))`;
      await sql`insert into claude_code_recall_receipts
        (id,user_id,subject_id,conversation_id,context_epoch,state_ids,context_sha256,recalled_at,expires_at)
        values (${randomUUID()},${user},'fixture','claude-code:retirement',0,ARRAY[${randomUUID()}::uuid],${"b".repeat(64)},now(),now()+interval '24 hours')`;
      for (let index = 0; index < 9; index++) {
        await sql`insert into claude_album_photos
          (id,user_id,object_key,filename,mime_type,size_bytes,sha256,why_saved,source_attachment_id,source_message_id,trigger_user_message_id)
          values (${randomUUID()},${user},${`claude-album/test/${index}`},${`fixture-${index}.jpg`},'image/jpeg',1,${"a".repeat(64)},'test fixture',${index === 0 ? attachment : randomUUID()},${message},${message})`;
      }
      assert.equal((await sql`select count(*)::int as count from claude_album_photos`)[0].count, 9);
      await assert.rejects(() => assertRetired(sql), assert.AssertionError, "pre-retirement witness must reject the 0104 schema");
      const before = await snapshot(sql);
      officialRunner(url);
      await assertRetired(sql);
      assert.deepEqual(await snapshot(sql, before), survivors(before, await snapshot(sql, before)), "every non-album table and row stays identical");
      const rows = await sql`select created_at::text as created_at from public.leilei_schema_migrations order by created_at`;
      assert.deepEqual(rows.map(row => row.created_at), journal.entries.slice(retirementIndex - 1).map((entry: { when: number }) => String(entry.when)));
      officialRunner(url);
      assert.deepEqual(await snapshot(sql, before), survivors(before, await snapshot(sql, before)));
      assert.equal((await sql`select count(*)::int as count from public.leilei_schema_migrations`)[0].count, journal.entries.length - retirementIndex + 1);
    });
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
