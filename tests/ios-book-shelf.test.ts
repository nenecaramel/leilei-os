import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { swiftc, swiftUnavailable } from "./helpers/swift-toolchain.js";

const root = "ios/LeileiOS/LeileiOS/Pages/";
const logic = ["BookModels", "BookShelf", "BookSpine", "BookSpineText", "BookLibrary", "BookSamples", "Reader/BookReaderSettings", "Reader/BookPageCount"]
  .map((name) => `${root}Book/${name}.swift`);

test("book sections, row packing, generated spines and on-device storage", { skip: swiftUnavailable, timeout: 180_000 }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), "leilei-book-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // The app target defaults to the main actor; compile its files the same way.
  const [command, args] = swiftc([
    "-parse-as-library", "-swift-version", "5", "-default-isolation", "MainActor",
    "-module-cache-path", join(dir, "cache"),
    ...logic, "tests/fixtures/ios-book-shelf.swift", "-o", join(dir, "check"),
  ]);
  const build = spawnSync(command, args, { encoding: "utf8", timeout: 150_000 });
  assert.equal(build.status, 0, build.stderr);
  const run = spawnSync(join(dir, "check"), [], { encoding: "utf8", timeout: 30_000 });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /Book shelf PASS/);
});

test("the Book page reads and writes the one on-device library", () => {
  const page = readFileSync(root + "BookView.swift", "utf8");
  assert.match(page, /BookLibrary\.shared/);
  assert.match(page, /BookDetailView\(bookID:/);
  assert.match(page, /BookEditorSheet\(/);
  for (const file of logic) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /import (SwiftUI|UIKit|Readium)/, file);
  }
});

test("the reader saves its place and highlights in the same library", () => {
  const session = readFileSync(root + "Book/Reader/BookReaderSession.swift", "utf8");
  assert.match(session, /BookLibrary\.shared/);
  assert.match(session, /recordPosition\(/);
  assert.match(session, /saveHighlight\(/);
  // The book library must stay usable without the reading engine.
  const users = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".swift"))
    .filter((name) => /import Readium/.test(readFileSync(join(root, name), "utf8")));
  assert.deepEqual(users.sort(), ["Book/Reader/BookFile.swift", "Book/Reader/BookReaderSession.swift"]);
});
