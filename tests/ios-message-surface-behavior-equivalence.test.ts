import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { withoutSwiftPaint } from './helpers/swift-paint.js';
const root='ios/LeileiOS/LeileiOS/Chat/';
const fixture='tests/fixtures/message-surface-main-52c957c1/';
const baseline=readFileSync(fixture+'NativeLiveMessageSurface.swift','utf8');
const compact=(s:string)=>s.replace(/\/\/[^\n]*/g,'').replace(/\s+/g,'');
function block(s:string,marker:string) {
  const start=s.indexOf(marker);assert.ok(start>=0,marker);
  const open=s.indexOf('{',start);let end=open+1,depth=1;
  for (;depth && end<s.length;end++) { if(s[end]==='{')depth++;else if(s[end]==='}')depth--; }
  assert.equal(depth,0,marker);return compact(s.slice(open+1,end-1));
}
const blob=(s:Buffer)=>createHash('sha1').update(`blob ${s.length}\0`).update(s).digest('hex');
// Only the intentional native scrolling wrapper around status content is new.
// Its inner content and every existing observer/action remain exact comparisons.
function withoutStatusScrollWrappers(source:string) {
  let result=source;
  for(let start=result.indexOf('Self.scrollableState {');start>=0;start=result.indexOf('Self.scrollableState {')) {
    const open=result.indexOf('{',start);let end=open+1,depth=1;
    for(;depth && end<result.length;end++) {if(result[end]==='{')depth++;else if(result[end]==='}')depth--;}
    assert.equal(depth,0,'status scroll wrapper');
    result=result.slice(0,start)+result.slice(open+1,end-1)+result.slice(end);
  }
  return result;
}
test('MessageSurface fixtures are exact blobs from main@52c957c1',()=>{
  const manifest=JSON.parse(readFileSync(fixture+'blobs.json','utf8'));
  for(const [file,sha] of Object.entries(manifest)) assert.equal(blob(readFileSync(fixture+file)),sha,file);
});
test('MessageSurface conserves its state, callbacks and action bodies',()=>{
  const current=readFileSync(root+'NativeLiveMessageSurface.swift','utf8');
  for(const marker of ['private var syncUnavailable:','private func copyMessage(','private func showCopyFeedback(']) {
    assert.equal(block(withoutStatusScrollWrappers(current),marker),block(baseline,marker),marker);
  }
  assert.match(current, /if !isAuthenticated \{\s*Self\.scrollableState \{ AppStateSurface\(title: "Sign in"\) \}/);
  // Wiring only: a second branch building the list would give it a second
  // identity, and SwiftUI would replace it when a turn starts or ends.
  assert.equal(current.match(/(?<!func )messageList\(/g)?.length, 1, 'one branch builds the message list');
  assert.match(current, /else if showsTranscript \{\s*messageList\(snapshot\)/);
  assert.match(current, /\.background\(chatTheme == \.iMessage \? Color\.clear : Color\(\.systemBackground\)\)/);
  const actions=(s:string)=>[...s.matchAll(/Button \{([\s\S]*?)\} label:/g)].map(m=>compact(m[1]));
  const [returnToLatest,loadOlder,...others]=actions(current);
  assert.deepEqual(others,[]);
  assert.equal(returnToLatest,'latestRequest.show(gliding:true)');
  // The list holds its place by itself; nothing is captured beforehand.
  assert.equal(loadOlder,actions(baseline)[1].replace('captureAnchor()',''),'loading older messages: guard/Task/await order');
});
// Chrome appearance (insets, offsets, spacing, fonts) is owner-tuned; its
// content, accessibility and transitions stay conserved.
test('Moved chrome retains its content, accessibility and transition ownership',()=>{
  const current=readFileSync(root+'NativeLiveMessageSurface.swift','utf8');
  const chrome=readFileSync(root+'MessageSurface/NativeLiveMessageSurfaceChrome.swift','utf8');
  const unpainted=(s:string)=>compact(withoutSwiftPaint(s));
  const payload=(name:string)=>unpainted(block(chrome.slice(chrome.indexOf('struct '+name)), 'var body:'));
  const copyStart=baseline.indexOf('HStack(spacing: 8)',baseline.indexOf('.overlay(alignment: .top)'));
  const copy=unpainted(baseline.slice(copyStart,baseline.indexOf('.transition(',copyStart))).replace('Text(copyFeedbackText)','Text(text)');
  assert.equal(payload('NativeLiveCopyFeedbackBanner'),copy);
  const arrowStart=baseline.indexOf('Image(systemName: "arrow.down")');
  assert.equal(payload('NativeLiveReturnToBottomGlyph'),unpainted(baseline.slice(arrowStart,baseline.indexOf('}\n                    .buttonStyle',arrowStart))));
  const olderStart=baseline.indexOf('HStack(spacing: 8)',baseline.indexOf('private func loadOlderButton'));
  assert.equal(payload('NativeLivePaginationLabel'),unpainted(baseline.slice(olderStart,baseline.indexOf('}\n            .buttonStyle',olderStart))));
  for(const marker of ['.overlay(alignment: .top)', '.overlay(alignment: .bottom)']) assert.ok(current.includes(marker));
  for(const modifier of ['.scale(scale: 0.9)', '.move(edge: .top)', '.accessibilityLabel("Scroll to latest")']) assert.ok(current.includes(modifier));
});
