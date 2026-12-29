import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import test from "node:test";
const root = "ios/LeileiOS/LeileiOS/";
const api = root + "Infrastructure/API/NativeLive/NativeLiveAPI.swift";
const contracts = root + "Infrastructure/API/NativeLive/NativeLiveAPIContracts.swift";

test("Native Live transport keeps one method per operation and DTOs stay passive", () => {
  assert.ok(existsSync(contracts));
  const methods = [...readFileSync(api, "utf8").matchAll(/^    func (\w+)\(/gm)].map(m => m[1]);
  assert.deepEqual(methods, [
    "nativeLiveConversations", "nativeLiveConversationPage", "createNativeLiveConversation", "renameNativeLiveConversation",
    "archiveNativeLiveConversation", "restoreNativeLiveConversation", "deleteNativeLiveConversation",
    "createNativeLiveAttachmentUploadSlot", "uploadNativeLiveAttachmentBytes", "completeNativeLiveAttachment", "nativeLiveAttachmentDownloadSlot",
    "prepareNativeLiveSend", "prepareNativeLiveRetry", "prepareNativeLiveEdit", "nativeLiveActiveTurn", "waitNativeLiveTurn",
    "nativeLiveRuntimeEvents", "nativeLiveRuntimeInteractions", "nativeLiveRuntimeControls", "resolveNativeLiveRuntimeInteraction", "createNativeLiveRuntimeControl",
    "nativeLiveCurrentPath", "waitNativeLiveConversationHead", "nativeLiveConversationRuntimeMetadata", "nativeLiveConversationHistorySnapshot",
    "createNativeLiveManualCompact", "nativeLiveManualCompact",
  ]);
  // The Swift check below executes the request and response shapes.
  assert.doesNotMatch(readFileSync(contracts, "utf8"), /URLSession|Task|AppModel|public struct/);
});

test("actual Swift contracts preserve omitted versus null fields and response envelopes", { skip: process.platform !== "darwin" }, () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "native-live-contracts-"));
  try {
    let implementation = contracts;
    if (!existsSync(contracts)) {
      const source = readFileSync(api, "utf8");
      implementation = path.join(dir, "Contracts.swift");
      writeFileSync(implementation, "import Foundation\n" + source.slice(source.indexOf("private struct NativeLiveExternalSessionRequestEnvelope:")).replaceAll("private struct ", "struct "));
    }
    // Execute the actual DTO with voice/text and allowed/unknown markers. This
    // catches both marker leaks into typed messages and unvalidated voice modes.
    const harness=path.join(dir,"ContractsChecks.swift");
    const extra=`
        for mode: NativeLiveInputMode in [.text, .voice] {
            for marker: String? in [nil, "live_call", "unknown"] {
                let send = try object(NativeLiveSendBody(dispatchTarget: "claude_code", requestId: "r", operation: "send", conversationId: "c", expectedHeadMessageId: nil, text: "text", attachmentIds: [], execution: nil, inputMode: mode, interactionMode: marker))
                let expected = mode == .voice && marker == "live_call"
                precondition((send["interaction_mode"] as? String) == (expected ? "live_call" : nil))
                precondition((send["input_mode"] as? String) == (mode == .voice ? "voice" : nil))
            }
        }
        print("Native Live six call modes PASS")
    `;
    const fixtureSource=readFileSync("tests/fixtures/native-live-api-contracts.swift","utf8");
    const insertion='        print("Native Live contracts PASS")';
    assert.equal(fixtureSource.split(insertion).length,2,"six-mode insertion anchor must occur exactly once");
    writeFileSync(harness,fixtureSource.replace(insertion,extra+insertion));
    const files = [root + "Infrastructure/NativeLiveRuntimeModels.swift", root + "Infrastructure/API/NativeLive/NativeLiveModels.swift", root + "Infrastructure/API/NativeLive/NativeLiveInputMode.swift", implementation, harness];
    const build = spawnSync("xcrun", ["swiftc", "-parse-as-library", "-module-cache-path", path.join(dir, "cache"), ...files, "-o", path.join(dir, "check")], { encoding: "utf8", timeout: 180000 });
    assert.equal(build.status, 0, build.stderr);
    const run = spawnSync(path.join(dir, "check"), [], { encoding: "utf8", timeout: 60000 });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), "Native Live six call modes PASS\nNative Live contracts PASS");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
