import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// KEYBOARD_ANIMATION points at another version of the animation, to see it fail.
const source = process.env.KEYBOARD_ANIMATION ?? 'ios/LeileiOS/LeileiOS/Navigation/SystemKeyboardAnimation.swift';

test('the keyboard animation runs on SwiftUI\'s render thread as well as on the main thread', {
  skip: process.platform !== 'darwin' ? 'Requires macOS' : false,
}, () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'keyboard-animation-'));
  try {
    cpSync('tests/fixtures/ios-keyboard-animation.swift', path.join(dir, 'main.swift'));
    // The app's own isolation settings: they decide what may run where.
    const build = spawnSync('xcrun', ['swiftc', '-swift-version', '5', '-default-isolation', 'MainActor',
      '-enable-upcoming-feature', 'NonisolatedNonsendingByDefault', '-module-cache-path', path.join(dir, 'modules'),
      source, path.join(dir, 'main.swift'), '-o', path.join(dir, 'animation')], { encoding: 'utf8', timeout: 120_000 });
    assert.equal(build.status, 0, build.stderr);
    const run = spawnSync(path.join(dir, 'animation'), [], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(run.signal, null, `crashed after:\n${run.stdout}${run.stderr}`);
    assert.match(run.stdout, /Keyboard animation PASS/, run.stdout + run.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
