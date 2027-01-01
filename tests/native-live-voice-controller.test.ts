import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

test("voice controller waits for final text, fails on timeout, and ignores cancelled session callbacks", {skip:process.platform !== "darwin"}, () => {
  const dir=mkdtempSync(join(tmpdir(),"leileios-voice-controller-"));
  try {
    const controller=readFileSync("ios/LeileiOS/LeileiOS/Chat/VoiceInputController.swift","utf8").replace(/^import (AVFoundation|Speech)\n/gm,"");
    const source=readFileSync("tests/fixtures/voice-input/apple-boundaries.swift","utf8")+"\n"+controller+"\n"+readFileSync("tests/fixtures/voice-input/controller-checks.swift","utf8");
    writeFileSync(join(dir,"controller.swift"),source);
    execFileSync("swiftc",["-parse-as-library",join(dir,"controller.swift"),"-o",join(dir,"check")]);
    assert.equal(execFileSync(join(dir,"check"),{encoding:"utf8"}).trim(),"controller lifecycle PASS");
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test("a held voice message cancels only when let go in or past the cancel area", {skip:process.platform !== "darwin"}, () => {
  const dir=mkdtempSync(join(tmpdir(),"leileios-voice-hold-"));
  try {
    execFileSync("swiftc",["-parse-as-library","ios/LeileiOS/LeileiOS/Chat/ComposerVoiceHold.swift","tests/fixtures/voice-input/hold-checks.swift","-o",join(dir,"check")]);
    assert.equal(execFileSync(join(dir,"check"),{encoding:"utf8"}).trim(),"voice hold PASS");
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test("composer keeps mic placeholder and arbitrates trailing tap versus hold in one native control", () => {
  const composer=readFileSync("ios/LeileiOS/LeileiOS/Chat/ChatComposer.swift","utf8");
  const voiceControl=readFileSync("ios/LeileiOS/LeileiOS/Chat/ComposerVoiceActionControl.swift","utf8");
  const chatView=readFileSync("ios/LeileiOS/LeileiOS/Chat/ChatView.swift","utf8");
  const controller=readFileSync("ios/LeileiOS/LeileiOS/Chat/VoiceInputController.swift","utf8");

  // The fixed trailing utility remains keyboard dismissal; voice owns only the primary action slot.
  assert.match(composer,/ComposerCircleButton\(\s*systemName: "chevron\.down"/);
  assert.match(composer,/accessibilityLabel\("Dismiss keyboard"\)/);
  assert.doesNotMatch(composer,/onDictationStart|dictationEnabled|isDictating|NativeLiveDictationWaveform/);

  // Trailing voice control preserves the original SwiftUI visual and layers
  // a transparent native interaction surface above it.
  assert.match(composer,/private var voiceActionButton: some View \{\s*ZStack \{\s*composerActionLabel[\s\S]*NativeLiveVoiceActionControl\(/);
  assert.doesNotMatch(composer,/private var voiceActionButton: some View \{\s*Menu \{/);
  assert.doesNotMatch(composer,/\.onLongPressGesture\(/);
  assert.match(voiceControl,/func makeUIView\([\s\S]*\) -> UIView \{\s*let view = UIView\(frame: \.zero\)[\s\S]*view\.backgroundColor = \.clear/);
  assert.doesNotMatch(voiceControl,/UIButton\(type: \.system\)/);
  assert.doesNotMatch(voiceControl,/UIImage\([\s\S]*systemName: "waveform"/);

  // A single UIKit arbiter owns tap and hold.
  assert.match(voiceControl,/struct NativeLiveVoiceActionControl: UIViewRepresentable/);
  assert.match(voiceControl,/UILongPressGestureRecognizer\(/);
  assert.match(voiceControl,/longPress\.minimumPressDuration = 0\.35/);
  assert.match(voiceControl,/UITapGestureRecognizer\(/);
  assert.match(voiceControl,/tap\.require\(toFail: longPress\)/);
  assert.match(voiceControl,/UIEditMenuInteraction\(/);
  assert.match(voiceControl,/editMenuInteraction\.presentEditMenu/);
  assert.match(voiceControl,/case \.began:[\s\S]*parent\.onVoicePress\(\)/);
  assert.match(voiceControl,/case \.ended, \.cancelled, \.failed:[\s\S]*parent\.onVoiceRelease\(\)/);
  assert.match(voiceControl,/VoiceInputLanguage\.allCases\.map/);
  assert.match(voiceControl,/language == parent\.voiceLanguage[\s\S]*\? \.on/);

  // Existing language and speech wiring remains.
  assert.match(chatView,/@State private var voiceLanguage: VoiceInputLanguage = \.english/);
  assert.match(chatView,/voiceLanguage: \$voiceLanguage/);
  assert.match(chatView,/onVoiceInteractionBegin: \{\s*voiceInput\.dismissStatusMessage\(\)/);
  assert.match(chatView,/voiceInput\.begin\(\s*language: voiceLanguage/);
  assert.match(controller,/case english = "en-US"/);
  assert.match(controller,/case chinese = "zh-CN"/);
  assert.match(controller,/SFSpeechRecognizer\(locale: language\.locale\)/);
  assert.doesNotMatch(controller,/SFSpeechRecognizer\(locale: \.current\)/);
  assert.match(controller,/func dismissStatusMessage\(\) \{\s*guard phase == \.idle else \{ return \}\s*errorMessage = nil/);
});
