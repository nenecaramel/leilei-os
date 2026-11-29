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

// Same two-step rule for the legacy import provenance columns on conversations and
// conversation_messages (all NULL in production, 2026-11-29). The schema no longer
// declares them either, so nothing can select them while the drop migration runs.
// source_message_id goes too: nothing imports native history any more (2026-11-29).
test("runtime code and schema no longer name the legacy import provenance columns", () => {
  let out = "";
  try {
    out = execFileSync("git", ["grep", "-n", "-E",
      "sourceConversationId|source_conversation_id|currentLeafSourceNodeId|current_leaf_source_node_id|"
        + "parentSourceNodeId|parent_source_node_id|\\bsourceNodeId|\\bsource_node_id|sourceFingerprint|source_fingerprint|"
        + "conversations\\.provider\\b|conversationMessages\\.sourceMessageId|conversationMessages\\.sourceCreatedAt|conversations\\.sourceCreatedAt|"
        + "conversations\\.sourceUpdatedAt|conversationMessages\\.sourceUpdatedAt",
      "--", "src", "scripts", "tools",
      // Other modules use sourceConversationId for "the conversation a memory came from".
      ":!src/domains/runtime"], {encoding: "utf8", stdio: ["ignore", "pipe", "ignore"]});
  } catch (error) {
    if ((error as {status?: number}).status !== 1) throw error;
  }
  assert.equal(out, "");
});
