import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { swiftc, swiftUnavailable } from "./helpers/swift-toolchain.js";

test("a time stands between messages that are far apart", { skip: swiftUnavailable, timeout: 180_000 }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), "leilei-time-gap-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [command, args] = swiftc([
    "-parse-as-library", "-swift-version", "5", "-default-isolation", "MainActor",
    "-module-cache-path", join(dir, "cache"),
    "ios/LeileiOS/LeileiOS/Chat/MessageSurface/MessageTimestampFormatter.swift",
    "ios/LeileiOS/LeileiOS/Chat/MessageSurface/NativeLiveTimeGap.swift",
    "tests/fixtures/ios-chat-time-gap.swift", "-o", join(dir, "check"),
  ]);
  const build = spawnSync(command, args, { encoding: "utf8", timeout: 150_000 });
  assert.equal(build.status, 0, build.stderr);
  const run = spawnSync(join(dir, "check"), [], { encoding: "utf8", timeout: 30_000 });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /Chat time gap PASS/);
});
