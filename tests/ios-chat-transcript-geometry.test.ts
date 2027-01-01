import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('the chat transcript holds the latest message, or the one being read, through every change', { skip: process.platform !== 'darwin' }, () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'leilei-transcript-'));
  try {
    copyFileSync('tests/fixtures/ios-chat-transcript-geometry.swift', path.join(dir, 'main.swift'));
    const build = spawnSync('xcrun', ['swiftc', '-module-cache-path', path.join(dir, 'modules'),
      'ios/LeileiOS/LeileiOS/Chat/MessageSurface/ChatTranscriptGeometry.swift', path.join(dir, 'main.swift'), '-o', path.join(dir, 'check')],
    { encoding: 'utf8', timeout: 120_000 });
    assert.equal(build.status, 0, build.stderr);
    const run = spawnSync(path.join(dir, 'check'), [], { encoding: 'utf8', timeout: 60_000 });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /Chat transcript geometry PASS/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
