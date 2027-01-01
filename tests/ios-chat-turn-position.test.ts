import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// CHAT_TURN_SURFACE points at another version of the surface, to see it fail.
const surface = process.env.CHAT_TURN_SURFACE;

test('the message list keeps its identity and place while a turn starts and ends', {
  skip: process.platform !== 'darwin' || !process.env.UI_SURFACE_SIMULATOR_ID ? 'Requires macOS and UI_SURFACE_SIMULATOR_ID' : false,
}, () => {
  const simulator = process.env.UI_SURFACE_SIMULATOR_ID!;
  const bundle = 'com.leileios.tests.turn-position';
  const dir = process.env.UI_SURFACE_RENDER_CACHE ?? mkdtempSync(path.join(os.tmpdir(), 'leilei-turn-position-'));
  mkdirSync(dir, { recursive: true });
  try {
    const project = path.join(dir, 'ios');
    cpSync('ios/LeileiOS', project, { recursive: true, preserveTimestamps: true, filter: p => !p.includes('xcuserdata') });
    if (surface) cpSync(surface, path.join(project, 'LeileiOS/Chat/NativeLiveMessageSurface.swift'));
    writeFileSync(path.join(project, 'LeileiOS/App/LeileiOSApp.swift'), readFileSync('tests/fixtures/ios-chat-turn-position.swift', 'utf8'));
    const build = spawnSync('xcodebuild', ['-project', path.join(project, 'LeileiOS.xcodeproj'), '-scheme', 'LeileiOS', '-sdk', 'iphonesimulator',
      '-destination', 'generic/platform=iOS Simulator', '-derivedDataPath', path.join(dir, 'build'), 'ARCHS=arm64', 'CODE_SIGNING_ALLOWED=NO',
      `PRODUCT_BUNDLE_IDENTIFIER=${bundle}`, 'build'], { encoding: 'utf8', timeout: 600_000, maxBuffer: 30_000_000 });
    assert.equal(build.status, 0, (build.stdout + build.stderr).split('\n').filter(l => l.includes('error:')).join('\n'));
    const install = spawnSync('xcrun', ['simctl', 'install', simulator, path.join(dir, 'build/Build/Products/Debug-iphonesimulator/LeileiOS.app')], { encoding: 'utf8' });
    assert.equal(install.status, 0, install.stderr);
    const run = spawnSync('xcrun', ['simctl', 'launch', '--console-pty', '--terminate-running-process', simulator, bundle], { encoding: 'utf8', timeout: 120_000 });
    console.info(run.stdout.trim());
    assert.match(run.stdout, /Chat turn position PASS/);
  } finally {
    spawnSync('xcrun', ['simctl', 'uninstall', simulator, bundle]);
    if (!process.env.UI_SURFACE_RENDER_CACHE) rmSync(dir, { recursive: true, force: true });
  }
});
