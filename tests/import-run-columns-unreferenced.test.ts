import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

// Two-step removal of the empty conversation import tables: the running code must stop
// naming the import-run columns before the migration drops them, or the old container
// would fail its inserts while a deploy overlaps. Only the schema may still declare them.
test("runtime code no longer writes or reads the import-run columns", () => {
  let out = "";
  try {
    out = execFileSync("git", ["grep", "-n", "-E",
      "firstSeenImportId|lastSeenImportId|first_seen_import_id|last_seen_import_id|conversationImport(Sources|Runs)",
      "--", "src", "scripts", "tools", ":!src/database/schema"], {encoding: "utf8", stdio: ["ignore", "pipe", "ignore"]});
  } catch (error) {
    if ((error as {status?: number}).status !== 1) throw error; // 1 = no match
  }
  assert.equal(out, "");
});
