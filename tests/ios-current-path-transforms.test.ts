import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const root = "ios/LeileiOS/LeileiOS/";
const ownerPath = root + "App/ConversationCoordination.swift";
const helper = root + "App/NativeLiveCurrentPathTransforms.swift";

test("current-path transformations are pure and coordination delegates to them", () => {
  assert.ok(existsSync(helper));
  const source = readFileSync(helper, "utf8");
  assert.doesNotMatch(source.replace(/\/\/[^\n]*/g, ""), /AppModel|@State|Task|UserDefaults|api\./);
  // The coordinator only decides when to merge; the Swift check below runs how.
  const owner = readFileSync(ownerPath, "utf8");
  for (const name of ["mergeNativeLiveRefresh", "mergeNativeLiveDelta"]) {
    assert.match(owner, new RegExp(`nativeLiveCurrentPath = NativeLiveCurrentPathTransforms\\.${name}\\(`));
    assert.doesNotMatch(owner, new RegExp(`func ${name}\\b`));
  }
});

test("actual Swift current-path transforms preserve refresh, delta, anchors and metadata", { skip: process.platform !== "darwin" }, () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "current-path-transforms-"));
  try {
    let implementation = helper;
    if (!existsSync(helper)) {
      // Execute the original functions for pre-extraction characterization as well.
      const owner = readFileSync(ownerPath, "utf8");
      const start = owner.indexOf("    private func mergeNativeLiveRefresh(");
      const end = owner.indexOf("    private func reflectCurrentPathInConversationList()", start);
      implementation = path.join(dir, "Transforms.swift");
      writeFileSync(implementation, "import Foundation\nenum NativeLiveCurrentPathTransforms {\n" + owner.slice(start, end).replaceAll("private func ", "static func ") + "}\n");
    }
    const files = [root + "Infrastructure/NativeLiveRuntimeModels.swift", root + "Infrastructure/API/NativeLive/NativeLiveModels.swift", root + "Infrastructure/API/NativeLive/NativeLiveInputMode.swift", implementation, "tests/fixtures/current-path-transforms.swift"];
    const build = spawnSync("xcrun", ["swiftc", "-parse-as-library", "-module-cache-path", path.join(dir, "cache"), ...files, "-o", path.join(dir, "check")], { encoding: "utf8", timeout: 180000 });
    assert.equal(build.status, 0, build.stderr);
    const run = spawnSync(path.join(dir, "check"), [], { encoding: "utf8", timeout: 60000 });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /Current path transforms PASS/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
