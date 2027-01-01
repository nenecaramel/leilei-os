import { SDK_DISALLOWED_TOOLS } from "../src/agent-sdk-disallowed-tools.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentSdkClaudeTransport,
} from "../src/agent-sdk-claude-transport.mjs";

function fakeQuery(messages, { error = null } = {}) {
  let closed = false;
  return {
    get closed() {
      return closed;
    },
    close() {
      closed = true;
    },
    async *[Symbol.asyncIterator]() {
      for (const message of messages) {
        yield message;
      }
      if (error) throw error;
    },
  };
}

function fakeConnectedMcpQuery(messages) {
  return {
    ...fakeQuery(messages),
    async mcpServerStatus() {
      return [{
        name: "leileios",
        status: "connected",
      }];
    },
    async reconnectMcpServer() {},
  };
}

function successFixture(sessionId = "provider-sdk-1") {
  return [
    {
      type: "system",
      subtype: "init",
      session_id: sessionId,
    },
    {
      type: "assistant",
      session_id: sessionId,
      message: {
        content: [{ type: "text", text: "READY" }],
      },
    },
    {
      type: "result",
      subtype: "success",
      session_id: sessionId,
      result: "READY",
    },
  ];
}

for (const enabled of [undefined, "0", "1"]) {
  for (const interactive of [false, true]) {
    test(`official Chrome launch flag is opt-in (${enabled ?? "unset"}, interactive=${interactive})`, async () => {
      let call;
      const permissions = [];
      const transport = new AgentSdkClaudeTransport({
        environment: enabled === undefined ? {} : { LEILEI_NATIVE_LIVE_CLAUDE_CHROME: enabled },
        queryImpl: (input) => {
          call = input;
          return {
            close() {},
            async *[Symbol.asyncIterator]() {
              if (interactive) {
                const decision = await input.options.canUseTool(
                  "mcp__claude-in-chrome__computer",
                  { action: "left_click", tabId: 1 },
                  { toolUseID: "chrome-permission-test" },
                );
                assert.equal(decision.behavior, "deny");
              }
              yield* successFixture();
            },
          };
        },
      });
      const result = interactive
        ? await transport.executeTurn("hello", { permissionHandler: async (request) => {
          permissions.push(request);
          return { decision: "deny", message: "Browser action denied by user" };
        } })
        : await transport.sendNew("hello");
      assert.equal(result.providerSessionId, "provider-sdk-1");
      assert.deepEqual(call.options.extraArgs, enabled === "1" ? { chrome: null } : undefined);
      assert.deepEqual(call.options.settingSources, ["user", "project", "local"]);
      assert.equal(call.options.allowedTools, undefined);
      assert.notEqual(call.options.permissionMode, "bypassPermissions");
      if (interactive) assert.equal(typeof call.options.canUseTool, "function", "preserve permission callback");
      assert.deepEqual(permissions.map((request) => request.toolName), interactive ? ["mcp__claude-in-chrome__computer"] : []);
    });
  }
}

test("invalid Chrome switch fails before starting an SDK query", () => {
  let called = false;
  assert.throws(() => new AgentSdkClaudeTransport({
    environment: { LEILEI_NATIVE_LIVE_CLAUDE_CHROME: "maybe" },
    queryImpl: () => { called = true; return fakeQuery(successFixture()); },
  }), /LEILEI_NATIVE_LIVE_CLAUDE_CHROME must be 0 or 1/u);
  assert.equal(called, false);
});

test("sendNew omits the Claude Code preset and preserves normalized event parity", async () => {
  let call;
  const transport = new AgentSdkClaudeTransport({
    environment: { HOME: "/Users/leilei" },
    cwd: "/workspace/leilei-os",
    queryImpl: (input) => {
      call = input;
      return fakeQuery(successFixture());
    },
  });

  const emitted = [];
  transport.events.on("normalized-event", (event) => {
    emitted.push(event);
  });

  const result = await transport.sendNew("remember this");

  assert.deepEqual(call, {
    prompt: "remember this",
    options: {
      cwd: "/workspace/leilei-os",
      env: {
        HOME: "/Users/leilei",
        LEILEI_MIND_HOOK_DISABLED: "0",
        DISABLE_AUTO_COMPACT: "1",
        CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1",
        CLAUDE_CODE_ENTRYPOINT: "sdk-ts",
      },
      disallowedTools: [...SDK_DISALLOWED_TOOLS],
      settingSources: ["user", "project", "local"],
      verbatimPrompts: true,
    },
  });
  assert.equal(result.providerSessionId, "provider-sdk-1");
  assert.deepEqual(
    result.normalizedEvents.map((event) => event.type),
    ["session", "text", "result"],
  );
  assert.deepEqual(result.normalizedEvents, emitted);
});

test("explicit model/thinking/effort selection reaches query options and returns applied readback", async () => {
  let call;
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    queryImpl: (input) => {
      call = input;
      return {
        close() {},
        async getSettings() {
          return {
            applied: {
              model: "claude-opus-5-5",
              effort: "medium",
            },
          };
        },
        async supportedModels() {
          return [
            {
              value: "claude-opus-5-5",
              displayName: "Claude Opus 5.5",
              description: "test",
              supportsEffort: true,
              supportedEffortLevels: [
                "low",
                "medium",
                "high",
                "xhigh",
                "max",
              ],
              supportsAdaptiveThinking: true,
            },
          ];
        },
        async *[Symbol.asyncIterator]() {
          for (const message of successFixture("provider-model")) {
            yield message;
          }
        },
      };
    },
  });

  const result = await transport.sendNew("hello", {
    model: "claude-opus-5-5",
    thinking: "adaptive",
    effort: "medium",
  });

  assert.equal(call.options.model, "claude-opus-5-5");
  assert.deepEqual(call.options.thinking, { type: "adaptive" });
  assert.equal(call.options.effort, "medium");
  assert.equal(result.executionReadbackError, null);
  assert.deepEqual(result.executionReadback.applied, {
    model: "claude-opus-5-5",
    effort: "medium",
  });
  assert.equal(
    result.executionReadback.capability.supports_adaptive_thinking,
    true,
  );
});

test("resume passes provider session identity without forking", async () => {
  let call;
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    sessionMessagesImpl: async () => [{ type: "assistant" }],
    queryImpl: (input) => {
      call = input;
      return fakeQuery(successFixture("provider-root"));
    },
  });

  const result = await transport.resume(
    "provider-root",
    "what was it?",
  );

  assert.equal(call.options.resume, "provider-root");
  assert.equal("forkSession" in call.options, false);
  assert.equal(result.providerSessionId, "provider-root");
});

test("fork uses resume plus forkSession and requires a new provider session id", async () => {
  let call;
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    sessionMessagesImpl: async () => [{ type: "assistant" }],
    queryImpl: (input) => {
      call = input;
      return fakeQuery(successFixture("provider-fork"));
    },
  });

  const result = await transport.fork(
    "provider-root",
    "branch prompt",
  );

  assert.equal(call.options.resume, "provider-root");
  assert.equal(call.options.forkSession, true);
  assert.equal(result.providerSessionId, "provider-fork");

  const conflicting = new AgentSdkClaudeTransport({
    environment: {},
    sessionMessagesImpl: async () => [{ type: "assistant" }],
    queryImpl: () => fakeQuery(successFixture("provider-root")),
  });
  await assert.rejects(
    () => conflicting.fork("provider-root", "branch prompt"),
    (error) =>
      error.runtimeCode === "PROVIDER_SESSION_CONFLICT"
      && /same provider session id/i.test(error.message),
  );
});

test("resume and fork reject an absent local parent transcript before query", async () => {
  let queryCalls = 0;
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    cwd: "/workspace/leilei-os",
    sessionMessagesImpl: async (sessionId, options) => {
      assert.equal(sessionId, "missing-parent");
      assert.deepEqual(options, {
        dir: "/workspace/leilei-os",
        limit: 1,
      });
      return [];
    },
    queryImpl: () => {
      queryCalls += 1;
      return fakeQuery(successFixture("unexpected"));
    },
  });

  for (const run of [
    () => transport.resume("missing-parent", "resume"),
    () => transport.fork("missing-parent", "fork"),
  ]) {
    await assert.rejects(
      run,
      (error) =>
        error.runtimeCode === "NO_PROVIDER_SESSION"
        && error.parentSessionId === "missing-parent"
        && /complete durable transcript/i.test(error.message),
    );
  }
  assert.equal(queryCalls, 0);
});

test("session preflight read failures stay RUNTIME_UNAVAILABLE", async () => {
  const cause = new Error("session store unreadable");
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    sessionMessagesImpl: async () => {
      throw cause;
    },
    queryImpl: () => fakeQuery(successFixture("unexpected")),
  });

  await assert.rejects(
    () => transport.fork("provider-root", "branch prompt"),
    (error) =>
      error.runtimeCode === "RUNTIME_UNAVAILABLE"
      && error.cause === cause
      && /failed to inspect/i.test(error.message),
  );
});

test("normal turns expose the latest live context usage with provider auto-compact disabled", async () => {
  let usageCalls = 0;
  let queryInput;
  const transport = new AgentSdkClaudeTransport({
    environment: {
      DISABLE_AUTO_COMPACT: "0",
      CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "0",
    },
    queryImpl: (input) => {
      queryInput = input;
      return {
        close() {},
        async getContextUsage() {
        usageCalls += 1;
        const percentage =
          usageCalls === 1 ? 74 : usageCalls === 2 ? 75 : 76;
        return {
          model: "claude-opus-5-5",
          totalTokens: percentage * 10000,
          maxTokens: 1000000,
          rawMaxTokens: 1000000,
          percentage,
          categories: [
            {
              name: "Messages",
              tokens: percentage * 9000,
              kind: "used",
            },
          ],
        };
      },
      async *[Symbol.asyncIterator]() {
        yield {
          type: "system",
          subtype: "init",
          session_id: "provider-context",
        };
        yield {
          type: "assistant",
          session_id: "provider-context",
          message: {
            content: [{ type: "text", text: "working" }],
          },
        };
        yield {
          type: "assistant",
          session_id: "provider-context",
          message: {
            content: [{ type: "text", text: "READY" }],
          },
        };
        yield {
          type: "result",
          subtype: "success",
          session_id: "provider-context",
          result: "READY",
        };
      },
      };
    },
  });

  const result = await transport.sendNew("hello");
  assert.equal(usageCalls, 3);

  assert.deepEqual(result.contextUsage, {
    model: "claude-opus-5-5",
    total_tokens: 760000,
    max_tokens: 1000000,
    raw_max_tokens: 1000000,
    percentage: 76,
    categories: [
      {
        name: "Messages",
        tokens: 684000,
        kind: "used",
        is_deferred: null,
      },
    ],
  });
  assert.equal(result.contextUsageError, null);
  assert.equal(
    queryInput.options.env.DISABLE_AUTO_COMPACT,
    "1",
  );
  assert.equal(
    queryInput.options.env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS,
    "1",
  );
});

test("compact uses a dedicated non-verbatim control path and returns lifecycle observability", async () => {
  let call;
  let compactUsageCalls = 0;
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    sessionMessagesImpl: async () => [{ type: "assistant" }],
    queryImpl: (input) => {
      call = input;
      return {
        close() {},
        async getContextUsage() {
          compactUsageCalls += 1;
          if (compactUsageCalls > 1) {
            throw new Error("query already finished");
          }
          return {
            model: "claude-opus-5-5",
            totalTokens: 1302,
            maxTokens: 1000000,
            rawMaxTokens: 1000000,
            percentage: 0.1302,
            categories: [],
          };
        },
        async *[Symbol.asyncIterator]() {
          yield {
            type: "system",
            subtype: "init",
            session_id: "provider-root",
          };

          await input.options.hooks.PreCompact[0].hooks[0]({
            hook_event_name: "PreCompact",
            trigger: "manual",
            custom_instructions: null,
          });

          yield {
            type: "system",
            subtype: "compact_boundary",
            session_id: "provider-root",
            compact_metadata: {
              trigger: "manual",
              pre_tokens: 28485,
              post_tokens: 1302,
              duration_ms: 10123,
              preserved_segment: {
                head_uuid: "head",
                anchor_uuid: "anchor",
                tail_uuid: "tail",
              },
            },
          };

          await input.options.hooks.PostCompact[0].hooks[0]({
            hook_event_name: "PostCompact",
            trigger: "manual",
            compact_summary: "summary with durable marker",
          });

          yield {
            type: "result",
            subtype: "success",
            session_id: "provider-root",
            result: "",
          };
        },
      };
    },
  });

  await transport.compact("provider-root", null, null, "  保留她的原话。\n别写技术细节。 ");
  assert.equal(call.prompt, "/compact 保留她的原话。\n别写技术细节。");
  await transport.compact("provider-root", null, null, "  ");
  assert.equal(call.prompt, "/compact");
  compactUsageCalls = 0;
  const result = await transport.compact("provider-root");

  assert.equal(compactUsageCalls, 2);
  assert.equal(call.prompt, "/compact");
  assert.equal(call.options.resume, "provider-root");
  assert.equal(call.options.verbatimPrompts, false);
  assert.ok(call.options.hooks);
  assert.equal(result.providerSessionId, "provider-root");
  assert.deepEqual(result.contextUsage, {
    model: "claude-opus-5-5",
    total_tokens: 1302,
    max_tokens: 1000000,
    raw_max_tokens: 1000000,
    percentage: 0.1302,
    categories: [],
  });
  assert.deepEqual(result.compaction.boundary, {
    trigger: "manual",
    pre_tokens: 28485,
    post_tokens: 1302,
    duration_ms: 10123,
    preserved_segment: {
      head_uuid: "head",
      anchor_uuid: "anchor",
      tail_uuid: "tail",
    },
  });
  assert.deepEqual(result.compaction.preCompact, [
    {
      hookEventName: "PreCompact",
      trigger: "manual",
      customInstructions: null,
    },
  ]);
  assert.deepEqual(result.compaction.postCompact, [
    {
      hookEventName: "PostCompact",
      trigger: "manual",
      summary: "summary with durable marker",
    },
  ]);
});

test("compact refuses to claim success if the SDK emits no compact boundary", async () => {
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    sessionMessagesImpl: async () => [{ type: "assistant" }],
    queryImpl: () => fakeQuery([
      {
        type: "system",
        subtype: "init",
        session_id: "provider-root",
      },
      {
        type: "result",
        subtype: "success",
        session_id: "provider-root",
        result: "",
      },
    ]),
  });

  await assert.rejects(
    () => transport.compact("provider-root"),
    (error) =>
      error.runtimeCode === "CLAUDE_PROCESS_FAILED"
      && /without a compact boundary/i.test(error.message),
  );
});

test("SDK terminal error results map into existing runtime failure semantics", async () => {
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    queryImpl: () => fakeQuery([
      {
        type: "system",
        subtype: "init",
        session_id: "provider-sdk-failure",
      },
      {
        type: "result",
        subtype: "error_during_execution",
        session_id: "provider-sdk-failure",
        errors: ["permission denied"],
      },
    ]),
  });

  await assert.rejects(
    () => transport.sendNew("hello"),
    (error) =>
      error.runtimeCode === "CLAUDE_PROCESS_FAILED"
      && /permission denied/i.test(error.message),
  );
});

test("query transport exceptions map into existing process failure semantics", async () => {
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    queryImpl: () =>
      fakeQuery([], { error: new Error("sdk subprocess died") }),
  });

  await assert.rejects(
    () => transport.sendNew("hello"),
    (error) =>
      error.runtimeCode === "CLAUDE_PROCESS_FAILED"
      && /sdk subprocess died/i.test(error.message),
  );
});

test("abort closes the active SDK query and reports ABORTED", async () => {
  let release;
  let active;
  const gate = new Promise((resolve) => {
    release = resolve;
  });

  const transport = new AgentSdkClaudeTransport({
    environment: {},
    queryImpl: () => {
      let closed = false;
      active = {
        close() {
          closed = true;
          release();
        },
        async *[Symbol.asyncIterator]() {
          yield {
            type: "system",
            subtype: "init",
            session_id: "provider-abort",
          };
          await gate;
          if (!closed) {
            yield {
              type: "result",
              subtype: "success",
              session_id: "provider-abort",
              result: "should not finish",
            };
          }
        },
      };
      return active;
    },
  });

  const run = transport.sendNew("long task");
  await new Promise((resolve) => setImmediate(resolve));
  transport.abort();

  await assert.rejects(
    () => run,
    (error) => error.runtimeCode === "ABORTED",
  );
  assert.ok(active);
});

test("refuses API-key mode and keeps subscription-auth boundary", () => {
  assert.throws(
    () =>
      new AgentSdkClaudeTransport({
        environment: { ANTHROPIC_API_KEY: "forbidden" },
        queryImpl: () => fakeQuery([]),
      }),
    /ANTHROPIC_API_KEY/,
  );
});

test("SDK loading stays lazy so the old transport remains a valid rollback", async () => {
  let loadCalls = 0;
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    loadQuery: async () => {
      loadCalls += 1;
      return () => fakeQuery(successFixture("lazy-provider"));
    },
  });

  assert.equal(loadCalls, 0);
  const result = await transport.sendNew("hello");
  assert.equal(loadCalls, 1);
  assert.equal(result.providerSessionId, "lazy-provider");
});


test("interactive foreground execution uses the dedicated turn handle with verbatim streaming", async () => {
  let call;
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    cwd: "/workspace/leilei-os",
    sessionMessagesImpl: async () => [{ type: "assistant" }],
    queryImpl: (input) => {
      call = input;
      return {
        close() {},
        async *[Symbol.asyncIterator]() {
          yield {
            type: "system",
            subtype: "init",
            session_id: "provider-interactive-child",
          };
          yield {
            type: "stream_event",
            session_id: "provider-interactive-child",
            event: {
              type: "content_block_delta",
              index: 0,
              delta: {
                type: "text_delta",
                text: "hel",
              },
            },
          };
          yield {
            type: "result",
            subtype: "success",
            session_id: "provider-interactive-child",
            result: "hello",
          };
        },
      };
    },
  });

  const emitted = [];
  const delivered = [];
  transport.events.on("normalized-event", (event) => {
    emitted.push(event.type);
  });

  const result = await transport.executeTurn(
    "branch prompt",
    {
      mode: "fork",
      parentProviderSessionId: "provider-parent",
      streaming: true,
      onNormalizedEvent: async (event) => {
        delivered.push(event.type);
      },
    },
  );

  assert.equal(
    typeof call.prompt?.[Symbol.asyncIterator],
    "function",
  );
  assert.equal(call.options.resume, "provider-parent");
  assert.equal(call.options.forkSession, true);
  assert.equal(call.options.verbatimPrompts, true);
  // No LeileiOS prompt and no Claude Code preset: the SDK minimal default.
  assert.equal(call.options.systemPrompt, undefined);
  assert.equal(call.options.includePartialMessages, true);
  assert.equal(
    result.providerSessionId,
    "provider-interactive-child",
  );
  assert.deepEqual(
    result.normalizedEvents.map((event) => event.type),
    ["session", "partial_text", "result"],
  );
  assert.deepEqual(
    emitted,
    ["session", "partial_text", "result"],
  );
  assert.deepEqual(
    delivered,
    ["session", "partial_text", "result"],
  );
});


test("steady local resume checks fresh native history before query and records it after the turn", async () => {
  const root = {
    type: "user",
    uuid: "61111111-1111-4111-8111-111111111111",
    parentUuid: null,
    message: { role: "user", content: "root" },
  };
  const first = {
    type: "assistant",
    uuid: "62222222-2222-4222-8222-222222222222",
    parentUuid: root.uuid,
    message: { role: "assistant", content: "first" },
  };
  const second = {
    type: "assistant",
    uuid: "63333333-3333-4333-8333-333333333333",
    parentUuid: first.uuid,
    message: { role: "assistant", content: "second" },
  };
  const third = {
    type: "assistant",
    uuid: "64444444-4444-4444-8444-444444444444",
    parentUuid: second.uuid,
    message: { role: "assistant", content: "third" },
  };
  const snapshots = [
    [root, first],
    [root, first, second],
    [root, first, second, third],
  ];

  let importCalls = 0, queryCalls = 0;
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    cwd: "/workspace/leilei-os",
    sessionMessagesImpl: async () => [{ type: "assistant" }],
    importSessionToStoreImpl: async (_sessionId, store) => {
      const entries = snapshots[queryCalls];
      importCalls += 1;
      assert.ok(entries, "unexpected extra local turn");
      await store.append({ subpath: undefined }, entries);
    },
    queryImpl: () => {
      queryCalls += 1;
      return fakeQuery(successFixture("provider-root"));
    },
  });

  const firstResult = await transport.executeTurn(
    "continue",
    {
      mode: "resume",
      parentProviderSessionId: "provider-root",
      parentProviderCheckpointId: first.uuid,
      requireProviderCheckpoint: true,
      streaming: true,
    },
  );
  assert.equal(firstResult.providerCheckpointId, second.uuid);

  const secondResult = await transport.executeTurn(
    "continue again",
    {
      mode: "resume",
      parentProviderSessionId: "provider-root",
      parentProviderCheckpointId: second.uuid,
      requireProviderCheckpoint: true,
      streaming: true,
    },
  );
  assert.equal(secondResult.providerCheckpointId, third.uuid);
  assert.equal(queryCalls, 2);
  assert.equal(importCalls, 5);
});

test("local checkpoint preflight rejects a broken ancestry before query", async () => {
  let queryCalls = 0;
  const checkpoint = {
    type: "assistant",
    uuid: "72222222-2222-4222-8222-222222222222",
    parentUuid: "missing-parent",
    message: { role: "assistant", content: "broken" },
  };
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    cwd: "/workspace/leilei-os",
    sessionMessagesImpl: async () => [{ type: "assistant" }],
    importSessionToStoreImpl: async (_sessionId, store) => {
      await store.append({ subpath: undefined }, [checkpoint]);
    },
    queryImpl: () => {
      queryCalls += 1;
      return fakeQuery(successFixture("must-not-run"));
    },
  });

  await assert.rejects(
    () =>
      transport.executeTurn(
        "continue",
        {
          mode: "resume",
          parentProviderSessionId: "provider-root",
          parentProviderCheckpointId: checkpoint.uuid,
          requireProviderCheckpoint: true,
          streaming: true,
        },
      ),
    (error) =>
      error.runtimeCode === "NO_PROVIDER_SESSION"
      && /prefix is not durably present/i.test(error.message),
  );
  assert.equal(queryCalls, 0);
});

test("interactive native schedule commands use Claude slash-command parsing", async () => {
  for (const command of [
    "/schedule list",
    "/routines daily at 9am review open pull requests",
  ]) {
    let call;
    const transport = new AgentSdkClaudeTransport({
      environment: {},
      queryImpl: (input) => {
        call = input;
        return fakeQuery(successFixture("provider-schedule"));
      },
    });

    const result = await transport.executeTurn(
      command,
      {
        mode: "new",
        parentProviderSessionId: null,
        streaming: true,
        controlPump: async () => {},
      },
    );

    assert.equal(call.prompt, command);
    assert.equal(call.options.verbatimPrompts, false);
    // No LeileiOS prompt and no Claude Code preset: the SDK minimal default.
  assert.equal(call.options.systemPrompt, undefined);
    assert.equal(call.options.includePartialMessages, true);
    assert.equal(result.providerSessionId, "provider-schedule");
  }
});

test("ordinary interactive turns keep verbatim streaming input", async () => {
  let call;
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    queryImpl: (input) => {
      call = input;
      return fakeQuery(successFixture("provider-ordinary"));
    },
  });

  await transport.executeTurn(
    "please schedule my notes conceptually",
    {
      mode: "new",
      parentProviderSessionId: null,
      streaming: true,
      controlPump: async () => {},
    },
  );

  assert.equal(
    typeof call.prompt?.[Symbol.asyncIterator],
    "function",
  );
  assert.equal(call.options.verbatimPrompts, true);
  assert.deepEqual(call.options.thinking, { type: "adaptive", display: "summarized" });
  // No LeileiOS prompt and no Claude Code preset: the SDK minimal default.
  assert.equal(call.options.systemPrompt, undefined);
});

test("interactive foreground event delivery failure is observability-only", async () => {
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    queryImpl: () => ({
      close() {},
      async *[Symbol.asyncIterator]() {
        for (const message of successFixture("provider-event-fail-soft")) {
          yield message;
        }
      },
    }),
  });

  const failures = [];
  transport.events.on(
    "event-delivery-error",
    (error) => failures.push(error),
  );

  let attempts = 0;
  const result = await transport.executeTurn(
    "hello",
    {
      mode: "new",
      parentProviderSessionId: null,
      streaming: true,
      onNormalizedEvent: async () => {
        attempts += 1;
        throw new Error("event delivery unavailable");
      },
    },
  );

  assert.equal(
    result.providerSessionId,
    "provider-event-fail-soft",
  );
  assert.equal(attempts, 3);
  assert.equal(failures.length, 1);
});


test("interactive foreground execution binds permission and question host callbacks", async () => {
  const sdkDecisions = [];
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    queryImpl: ({ options }) => ({
      close() {},
      async *[Symbol.asyncIterator]() {
        sdkDecisions.push(
          await options.canUseTool(
            "Write",
            { file_path: "/tmp/a", content: "x" },
            {
              toolUseID: "tool-write-1",
              requestId: "request-write-1",
            },
          ),
        );
        sdkDecisions.push(
          await options.canUseTool(
            "AskUserQuestion",
            {
              questions: [{
                question: "Theme",
                options: [
                  { label: "Light" },
                  { label: "Dark" },
                ],
              }],
            },
            {
              toolUseID: "tool-question-1",
              requestId: "request-question-1",
            },
          ),
        );
        for (const message of successFixture("provider-interactions")) {
          yield message;
        }
      },
    }),
  });

  const requests = [];
  const result = await transport.executeTurn(
    "hello",
    {
      mode: "new",
      parentProviderSessionId: null,
      streaming: true,
      permissionHandler: async (request) => {
        requests.push(["permission", request]);
        return {
          decision: "allow",
          updatedInput: {
            file_path: "/allowed/a",
            content: "rewritten",
          },
        };
      },
      questionHandler: async (request) => {
        requests.push(["question", request]);
        return {
          decision: "answer",
          answers: {
            Theme: "Dark",
          },
        };
      },
    },
  );

  assert.equal(result.providerSessionId, "provider-interactions");
  assert.deepEqual(
    requests.map(([kind]) => kind),
    ["permission", "question"],
  );
  assert.deepEqual(sdkDecisions, [
    {
      behavior: "allow",
      updatedInput: {
        file_path: "/allowed/a",
        content: "rewritten",
      },
    },
    {
      behavior: "allow",
      updatedInput: {
        questions: [{
          question: "Theme",
          options: [
            { label: "Light" },
            { label: "Dark" },
          ],
        }],
        answers: {
          Theme: "Dark",
        },
      },
    },
  ]);
});


test("interactive foreground control pump can queue a mid-turn user message on the same SDK query", async () => {
  const seenUserMessages = [];
  const receipts = [];
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    queryImpl: ({ prompt }) => ({
      close() {},
      async *[Symbol.asyncIterator]() {
        const iterator = prompt[Symbol.asyncIterator]();
        const first = await iterator.next();
        seenUserMessages.push({
          text: first.value.message.content[0].text,
          uuid: first.value.uuid,
        });
        yield {
          type: "system",
          subtype: "init",
          session_id: "provider-controlled",
        };
        const second = await iterator.next();
        seenUserMessages.push({
          text: second.value.message.content[0].text,
          uuid: second.value.uuid,
        });
        yield {
          type: "result",
          subtype: "success",
          session_id: "provider-controlled",
          result: "UPDATED",
        };
      },
    }),
  });

  const result = await transport.executeTurn(
    "initial",
    {
      mode: "new",
      parentProviderSessionId: null,
      streaming: true,
      userMessageUuid:
        "44444444-4444-4444-8444-444444444444",
      controlPump: async (controller) => {
        await new Promise((resolve) => setImmediate(resolve));
        receipts.push(
          controller.sendUserMessage(
            "mid-turn update",
            {
              uuid:
                "55555555-5555-4555-8555-555555555555",
            },
          ),
        );
      },
    },
  );

  assert.equal(result.providerSessionId, "provider-controlled");
  assert.deepEqual(seenUserMessages, [
    {
      text: "initial",
      uuid:
        "44444444-4444-4444-8444-444444444444",
    },
    {
      text: "mid-turn update",
      uuid:
        "55555555-5555-4555-8555-555555555555",
    },
  ]);
  assert.deepEqual(receipts, [{
    status: "queued",
    command_uuid:
      "55555555-5555-4555-8555-555555555555",
  }]);
});

test("interactive foreground control pump projects graceful interrupt as INTERRUPTED", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    queryImpl: () => ({
      close() {
        release();
      },
      async interrupt() {
        release();
        return { still_queued: [] };
      },
      async *[Symbol.asyncIterator]() {
        yield {
          type: "system",
          subtype: "init",
          session_id: "provider-interrupt-control",
        };
        await gate;
        throw new Error("provider interrupted execution");
      },
    }),
  });

  await assert.rejects(
    () =>
      transport.executeTurn(
        "long task",
        {
          mode: "new",
          parentProviderSessionId: null,
          streaming: true,
          controlPump: async (controller) => {
            await new Promise((resolve) => setImmediate(resolve));
            await controller.interrupt();
          },
        },
      ),
    (error) => error.runtimeCode === "INTERRUPTED",
  );
});


test("interactive foreground execution applies model thinking and effort selection", async () => {
  let call;
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    queryImpl: (input) => {
      call = input;
      return {
        close() {},
        async *[Symbol.asyncIterator]() {
          for (const message of successFixture("provider-selected-interactive")) {
            yield message;
          }
        },
      };
    },
  });

  const result = await transport.executeTurn(
    "hello",
    {
      mode: "new",
      parentProviderSessionId: null,
      streaming: true,
      execution: {
        model: "claude-sonnet-5",
        thinking: "adaptive",
        effort: "xhigh",
      },
    },
  );

  assert.equal(result.providerSessionId, "provider-selected-interactive");
  assert.equal(call.options.model, "claude-sonnet-5");
  assert.deepEqual(call.options.thinking, { type: "adaptive", display: "summarized" });
  assert.equal(call.options.effort, "xhigh");
  assert.equal(call.options.verbatimPrompts, true);
});


test("interactive foreground returns turn-boundary context usage without auto-compaction policy", async () => {
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    queryImpl: () => ({
      close() {},
      async getContextUsage() {
        return {
          model: "claude-opus-5-5",
          totalTokens: 760000,
          maxTokens: 1000000,
          rawMaxTokens: 1000000,
          percentage: 76,
          categories: [{
            name: "Messages",
            tokens: 700000,
            kind: "used",
            isDeferred: false,
          }],
        };
      },
      async *[Symbol.asyncIterator]() {
        yield {
          type: "system",
          subtype: "init",
          session_id: "provider-context-interactive",
        };
        yield {
          type: "assistant",
          session_id: "provider-context-interactive",
          message: {
            content: [{ type: "text", text: "done" }],
          },
        };
        yield {
          type: "result",
          subtype: "success",
          session_id: "provider-context-interactive",
          result: "done",
        };
      },
    }),
  });

  const result = await transport.executeTurn(
    "hello",
    {
      mode: "new",
      parentProviderSessionId: null,
      streaming: true,
    },
  );

  assert.deepEqual(result.contextUsage, {
    model: "claude-opus-5-5",
    total_tokens: 760000,
    max_tokens: 1000000,
    raw_max_tokens: 1000000,
    percentage: 76,
    categories: [{
      name: "Messages",
      tokens: 700000,
      kind: "used",
      is_deferred: false,
    }],
  });
  assert.equal(result.contextUsageError, null);
});


test("interactive foreground returns execution readback for the exact requested selection", async () => {
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    queryImpl: () => ({
      close() {},
      async getSettings() {
        return {
          applied: {
            model: "claude-opus-5-5",
            effort: "high",
          },
        };
      },
      async supportedModels() {
        return [{
          value: "claude-opus-5-5",
          displayName: "Claude Opus 5.5",
          description: "test model",
          supportsEffort: true,
          supportedEffortLevels: [
            "low",
            "medium",
            "high",
            "xhigh",
            "max",
          ],
          supportsAdaptiveThinking: true,
          supportsFastMode: false,
          supportsAutoMode: false,
        }];
      },
      async *[Symbol.asyncIterator]() {
        yield {
          type: "system",
          subtype: "init",
          session_id: "provider-execution-readback",
        };
        yield {
          type: "assistant",
          session_id: "provider-execution-readback",
          message: {
            content: [{ type: "text", text: "done" }],
          },
        };
        yield {
          type: "result",
          subtype: "success",
          session_id: "provider-execution-readback",
          result: "done",
        };
      },
    }),
  });

  const result = await transport.executeTurn(
    "hello",
    {
      mode: "new",
      parentProviderSessionId: null,
      streaming: true,
      execution: {
        model: "claude-opus-5-5",
        thinking: "adaptive",
        effort: "high",
      },
    },
  );

  assert.equal(result.executionReadbackError, null);
  assert.deepEqual(result.executionReadback, {
    requested: {
      model: "claude-opus-5-5",
      thinking: "adaptive",
      effort: "high",
    },
    applied: {
      model: "claude-opus-5-5",
      effort: "high",
    },
    capability: {
      value: "claude-opus-5-5",
      display_name: "Claude Opus 5.5",
      description: "test model",
      supports_effort: true,
      supported_effort_levels: [
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
      ],
      supports_adaptive_thinking: true,
      supports_fast_mode: false,
      supports_auto_mode: false,
    },
    supported_models: [{
      value: "claude-opus-5-5",
      display_name: "Claude Opus 5.5",
      description: "test model",
      supports_effort: true,
      supported_effort_levels: [
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
      ],
      supports_adaptive_thinking: true,
      supports_fast_mode: false,
      supports_auto_mode: false,
    }],
  });
});


test("deleteSession delegates to Agent SDK with the daemon cwd", async () => {
  const calls = [];
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    cwd: "/workspace/leilei-os",
    queryImpl: () => fakeQuery([]),
    deleteSessionImpl: async (sessionId, options) => {
      calls.push({ sessionId, options });
    },
  });

  await transport.deleteSession("provider-old");

  assert.deepEqual(calls, [{
    sessionId: "provider-old",
    options: { dir: "/workspace/leilei-os" },
  }]);
});


test("listSessions reads the current working directory without mutating any session", async () => {
  let options;
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    cwd: "/workspace/leilei-os",
    listSessionsImpl: async (input) => {
      options = input;
      return [
        {
          sessionId: "external-session-1",
          summary: "Current Claude Code work",
          customTitle: "Runtime work",
          firstPrompt: "continue",
          gitBranch: "main",
          cwd: "/workspace/leilei-os",
          lastModified: 123,
          createdAt: 100,
        },
      ];
    },
  });

  const sessions = await transport.listSessions();

  assert.deepEqual(options, {
    dir: "/workspace/leilei-os",
    limit: 100,
    offset: 0,
    includeWorktrees: false,
  });
  assert.deepEqual(sessions, [
    {
      sessionId: "external-session-1",
      summary: "Current Claude Code work",
      customTitle: "Runtime work",
      firstPrompt: "continue",
      gitBranch: "main",
      cwd: "/workspace/leilei-os",
      lastModified: 123,
      createdAt: 100,
    },
  ]);
});


test("LeileiOS MCP is injected into every foreground Agent SDK turn", async () => {
  let call;
  const mcpServerConfig = {
    type: "http",
    url: "https://leilei-os.example/internal/native-live-mcp",
    headers: {
      Authorization: "Bearer relay-secret",
    },
  };
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    mcpServerConfig,
    queryImpl: (input) => {
      call = input;
      return fakeConnectedMcpQuery(successFixture("provider-mcp"));
    },
  });

  const result = await transport.executeTurn(
    "read today's todo",
    {
      mode: "new",
      parentProviderSessionId: null,
      streaming: true,
    },
  );

  assert.equal(result.providerSessionId, "provider-mcp");
  assert.deepEqual(call.options.mcpServers, {
    leileios: mcpServerConfig,
  });
  assert.equal(call.options.allowedTools, undefined);
});

test("LeileiOS MCP is also injected into non-interactive resume turns", async () => {
  let call;
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    mcpServerConfig: {
      type: "http",
      url: "https://leilei-os.example/internal/native-live-mcp",
      headers: {
        Authorization: "Bearer relay-secret",
      },
    },
    sessionMessagesImpl: async () => [{ type: "assistant" }],
    queryImpl: (input) => {
      call = input;
      return fakeConnectedMcpQuery(successFixture("provider-existing"));
    },
  });

  await transport.resume("provider-existing", "continue");

  assert.equal(call.options.resume, "provider-existing");
  assert.equal(
    call.options.mcpServers.leileios.url,
    "https://leilei-os.example/internal/native-live-mcp",
  );
  assert.equal(call.options.allowedTools, undefined);
});


test("interactive foreground turn injects the local send_file MCP only when a handler is present", async () => {
  let call;
  let capturedHandler = null;
  const localServer = {
    type: "sdk",
    name: "local-send-file-test",
  };
  const remoteServer = {
    type: "http",
    url: "https://leilei-os.example/internal/native-live-mcp",
    headers: {
      Authorization: "Bearer relay-secret",
    },
  };
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    mcpServerConfig: remoteServer,
    createSendFileMcpServerImpl: async (handler) => {
      capturedHandler = handler;
      return localServer;
    },
    queryImpl: (input) => {
      call = input;
      return fakeConnectedMcpQuery(
        successFixture("provider-send-file"),
      );
    },
  });

  const sendFileHandler = async (input) => ({
    attachmentId: "66666666-6666-4666-8666-666666666666",
    filename: input.displayName ?? "report.pdf",
    mimeType: "application/pdf",
    sizeBytes: 123,
    sha256: "a".repeat(64),
    kind: "file",
  });

  const result = await transport.executeTurn(
    "make and send the report",
    {
      mode: "new",
      parentProviderSessionId: null,
      streaming: true,
      sendFileHandler,
    },
  );

  assert.equal(result.providerSessionId, "provider-send-file");
  assert.equal(capturedHandler, sendFileHandler);
  assert.deepEqual(call.options.mcpServers, {
    leileios: remoteServer,
    leileios_local: localServer,
  });
});

test("interactive foreground turn ignores retired album handlers and never registers album MCP", async () => {
  let call;
  let capturedHandlers = null;
  const localAlbumServer = {
    type: "sdk",
    name: "local-album-test",
  };
  const remoteServer = {
    type: "http",
    url: "https://leilei-os.example/internal/native-live-mcp",
    headers: {
      Authorization: "Bearer relay-secret",
    },
  };
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    mcpServerConfig: remoteServer,
    createAlbumMcpServerImpl: async (handlers) => {
      capturedHandlers = handlers;
      return localAlbumServer;
    },
    queryImpl: (input) => {
      call = input;
      return fakeConnectedMcpQuery(
        successFixture("provider-album-tools"),
      );
    },
  });

  const albumHandlers = {
    async savePhoto() {
      throw new Error("unused");
    },
    async searchPhotos() {
      return [];
    },
    async viewPhoto() {
      throw new Error("unused");
    },
    async sendPhoto() {
      throw new Error("unused");
    },
  };

  const result = await transport.executeTurn(
    "remember this photo",
    {
      mode: "new",
      parentProviderSessionId: null,
      streaming: true,
      albumHandlers,
    },
  );

  assert.equal(
    result.providerSessionId,
    "provider-album-tools",
  );
  assert.equal(capturedHandlers, null);
  assert.deepEqual(call.options.mcpServers, {
    leileios: remoteServer,
  });
});

test("interactive foreground turn trusts exact materialized attachment Read paths", async () => {
  const attachmentPath =
    "/tmp/leileios-native-live-inbox/c/p/a/photo.webp";
  let permissionCalls = 0;
  let sdkDecision = null;

  const transport = new AgentSdkClaudeTransport({
    environment: {},
    queryImpl: (input) => ({
      close() {},
      async *[Symbol.asyncIterator]() {
        sdkDecision =
          await input.options.canUseTool(
            "Read",
            { file_path: attachmentPath },
            {
              toolUseID:
                "toolu_transport_attachment_read",
            },
          );
        for (const message of successFixture("provider-attachment-read")) {
          yield message;
        }
      },
    }),
  });

  const result = await transport.executeTurn(
    "look at the attachment",
    {
      mode: "new",
      parentProviderSessionId: null,
      streaming: true,
      trustedReadPaths: [attachmentPath],
      permissionHandler: async () => {
        permissionCalls += 1;
        throw new Error("attachment Read must not prompt");
      },
    },
  );

  assert.equal(
    result.providerSessionId,
    "provider-attachment-read",
  );
  assert.deepEqual(
    sdkDecision,
    { behavior: "allow" },
  );
  assert.equal(permissionCalls, 0);
});

test("interactive foreground turn does not inject local send_file MCP without a handler", async () => {
  let call;
  let localFactoryCalls = 0;
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    createSendFileMcpServerImpl: async () => {
      localFactoryCalls += 1;
      return { type: "sdk" };
    },
    queryImpl: (input) => {
      call = input;
      return fakeQuery(successFixture("provider-no-send-file"));
    },
  });

  await transport.executeTurn(
    "hello",
    {
      mode: "new",
      parentProviderSessionId: null,
      streaming: true,
    },
  );

  assert.equal(localFactoryCalls, 0);
  assert.equal(call.options.mcpServers, undefined);
});

test("retired meme options cannot register a server or inject a hint; send_file remains available", async () => {
  let call; let retiredFactoryCalls = 0;
  const fileServer = {type: "sdk", name: "files"};
  const transport = new AgentSdkClaudeTransport({
    environment: {},
    createMemeMcpServerImpl: async () => {retiredFactoryCalls++; return {type: "sdk", name: "retired"};},
    createSendFileMcpServerImpl: async () => fileServer,
    queryImpl: input => {call = input; return fakeQuery(successFixture("ordinary"));},
  });
  await transport.executeTurn("hello", {
    mode: "new", parentProviderSessionId: null, streaming: true,
    memeHandlers: {sendMeme: async () => {throw new Error("retired");}},
    sendFileHandler: async () => {throw new Error("unused");},
  });
  assert.equal(retiredFactoryCalls, 0);
  assert.deepEqual(call.options.mcpServers, {leileios_local: fileServer});
  assert.equal(call.options.systemPrompt, undefined);
});

 test("all-directory listing preserves SDK cwd and never invents a default for unknown directories", async () => {
  let options;
  const transport = new AgentSdkClaudeTransport({ environment: {}, cwd: "/default", listSessionsImpl: async input => {
    options = input;
    return [{sessionId: "historical", cwd: "/historical"}, {sessionId: "unknown"}];
  }});
  const rows = await transport.listSessions({allDirectories: true});
  assert.equal(Object.hasOwn(options, "dir"), false);
  assert.deepEqual(rows.map(row => [row.sessionId, row.cwd]), [["historical", "/historical"]]);
});

test("Native Live SDK enables the same installed Mind Hook without mutating caller environment", () => {
  const environment = {LEILEI_MIND_HOOK_DISABLED: "0", HOME: "/tmp/leileios-test"};
  const transport = new AgentSdkClaudeTransport({environment});
  assert.equal(transport.environment.LEILEI_MIND_HOOK_DISABLED, "0");
  assert.equal(environment.LEILEI_MIND_HOOK_DISABLED, "0");
});

test("native interactive mode rejects unbranded mirrors and non-exact/fork requests before query", async () => {
  let calls = 0;
  const transport = new AgentSdkClaudeTransport({ environment: {}, cwd: '/synthetic', queryImpl() { calls++; assert.fail('invalid native request queried'); } });
  await assert.rejects(transport.executeTurn('synthetic', { mode: 'new', nativeSessionMirror: {} }), error => error.runtimeCode === 'PROVIDER_SESSION_CONFLICT');
  assert.equal(calls, 0);
});

test("daemon local-SDK exact resume rejects a copied session before consuming canonical user input", async () => {
  const sessionId = '00000000-0000-4000-8000-000000000041';
  const cp = '00000000-0000-4000-8000-000000000042';
  let delivered = 0;
  const transport = new AgentSdkClaudeTransport({ environment: {}, cwd: '/synthetic/local-daemon',
    sessionMessagesImpl: async () => [{ type: 'assistant' }],
    importSessionToStoreImpl: async (_id, store) => store.append({}, [{ type: 'assistant', uuid: cp, parentUuid: null }]),
    queryImpl: input => ({ close() {}, async *[Symbol.asyncIterator]() {
      assert.equal('sessionStore' in input.options, false);
      yield { type: 'system', subtype: 'init', session_id: 'copied-session' };
      const next = await input.prompt[Symbol.asyncIterator]().next();
      if (!next.done) delivered++;
      yield successFixture('copied-session')[2];
    } }),
  });
  await assert.rejects(transport.executeTurn('synthetic', { mode: 'resume', parentProviderSessionId: sessionId,
    parentProviderCheckpointId: cp, requireProviderCheckpoint: true }), error => error.runtimeCode === 'PROVIDER_SESSION_CONFLICT');
  assert.equal(delivered, 0, 'canonical prompt must never reach a copied native session');
});

test("daemon local-SDK exact resume delivers once and records the original session's new checkpoint", async () => {
  const sessionId = '00000000-0000-4000-8000-000000000051';
  const cp = '00000000-0000-4000-8000-000000000052';
  const user = '00000000-0000-4000-8000-000000000053';
  const child = '00000000-0000-4000-8000-000000000054';
  const entries = [{ type: 'assistant', uuid: cp, parentUuid: null,
    message: { role: 'assistant', content: 'synthetic parent' } }];
  let delivered = 0, queries = 0;
  const transport = new AgentSdkClaudeTransport({ environment: {}, cwd: '/synthetic/local-daemon',
    sessionMessagesImpl: async () => [{ type: 'assistant' }],
    importSessionToStoreImpl: async (id, store) => {
      assert.equal(id, sessionId);
      await store.append({}, entries);
    },
    queryImpl: input => {
      queries++;
      assert.equal(input.options.resume, sessionId);
      assert.equal(input.options.resumeSessionAt, cp);
      assert.notEqual(input.options.forkSession, true);
      assert.equal('sessionStore' in input.options, false);
      return { close() {}, async *[Symbol.asyncIterator]() {
        yield { type: 'system', subtype: 'init', session_id: sessionId };
        const iterator = input.prompt[Symbol.asyncIterator]();
        const prompt = await iterator.next();
        assert.equal(prompt.done, false);
        assert.equal(prompt.value.uuid, user);
        delivered++;
        entries.push(
          { type: 'user', uuid: user, parentUuid: cp, message: { role: 'user', content: 'synthetic' } },
          { type: 'assistant', uuid: child, parentUuid: user, message: { role: 'assistant', content: 'READY' } },
        );
        yield successFixture(sessionId)[1];
        yield successFixture(sessionId)[2];
      } };
    },
  });
  const result = await transport.executeTurn('synthetic', { mode: 'resume', parentProviderSessionId: sessionId,
    parentProviderCheckpointId: cp, requireProviderCheckpoint: true, userMessageUuid: user });
  assert.equal(queries, 1);
  assert.equal(delivered, 1);
  assert.equal(result.providerSessionId, sessionId);
  assert.equal(result.providerCheckpointId, child);
});

test("local exact resume refuses a newer Desktop turn even when the old checkpoint ancestry is cached", async () => {
  const sessionId = '00000000-0000-4000-8000-000000000061';
  const cp = '00000000-0000-4000-8000-000000000062';
  const laterUser = '00000000-0000-4000-8000-000000000063';
  const laterAssistant = '00000000-0000-4000-8000-000000000064';
  const transport = new AgentSdkClaudeTransport({ environment: {}, cwd: '/synthetic/local-daemon',
    sessionMessagesImpl: async () => [{ type: 'assistant' }],
    importSessionToStoreImpl: async (_id, store) => store.append({}, [
      { type: 'assistant', uuid: cp, parentUuid: null },
      { type: 'user', uuid: laterUser, parentUuid: cp, message: { role: 'user', content: 'Desktop continuation' } },
      { type: 'assistant', uuid: laterAssistant, parentUuid: laterUser },
    ]),
    queryImpl() { assert.fail('must not query or rewind unsynchronized native history'); },
  });
  transport.localCheckpointAncestry.set(sessionId, new Set([cp]));
  await assert.rejects(transport.executeTurn('new canonical input', { mode: 'resume', parentProviderSessionId: sessionId,
    parentProviderCheckpointId: cp, requireProviderCheckpoint: true,
    userMessageUuid: '00000000-0000-4000-8000-000000000065' }),
    error => error.runtimeCode === 'PROVIDER_SESSION_CONFLICT');
});

test("local exact resume permits same-user interrupted re-delivery but refuses unbound assistant and detached tails", async () => {
  const sessionId = '00000000-0000-4000-8000-000000000071';
  const cp = '00000000-0000-4000-8000-000000000072';
  const user = '00000000-0000-4000-8000-000000000073';
  const child = '00000000-0000-4000-8000-000000000074';
  const root = { type: 'assistant', uuid: cp, parentUuid: null };
  const interrupted = [
    { type: 'user', uuid: user, parentUuid: cp, message: { role: 'user', content: 'synthetic' } },
    { type: 'assistant', uuid: 'failed-tail', parentUuid: user },
    { type: 'user', uuid: 'tool-output', parentUuid: 'failed-tail',
      message: { role: 'user', content: [{ type: 'tool_result', content: 'synthetic' }] } },
  ];
  for (const [suffix, allowed] of [
    [interrupted, true],
    [[{ type: 'attachment', uuid: 'context', parentUuid: cp }], true],
    [[{ type: 'assistant', uuid: 'unknown-assistant', parentUuid: cp }], false],
    [[{ type: 'assistant', uuid: 'detached', parentUuid: null }], false],
    [[...interrupted, { type: 'user', uuid: 'another-user', parentUuid: 'tool-output' }], false],
  ]) {
    const entries = [root, ...suffix];
    let queries = 0, delivered = 0;
    const transport = new AgentSdkClaudeTransport({ environment: {}, cwd: '/synthetic/local-daemon',
      sessionMessagesImpl: async () => [{ type: 'assistant' }],
      importSessionToStoreImpl: async (_id, store) => store.append({}, entries),
      queryImpl: input => {
        queries++;
        return { close() {}, async *[Symbol.asyncIterator]() {
          yield successFixture(sessionId)[0];
          const prompt = await input.prompt[Symbol.asyncIterator]().next();
          assert.equal(prompt.value.uuid, user);
          delivered++;
          entries.push(
            { type: 'user', uuid: user, parentUuid: cp, message: { role: 'user', content: 'synthetic' } },
            { type: 'assistant', uuid: child, parentUuid: user },
          );
          yield successFixture(sessionId)[1];
          yield successFixture(sessionId)[2];
        } };
      },
    });
    const turn = transport.executeTurn('synthetic', { mode: 'resume', parentProviderSessionId: sessionId,
      parentProviderCheckpointId: cp, requireProviderCheckpoint: true, userMessageUuid: user });
    if (allowed) {
      const result = await turn;
      assert.equal(result.providerSessionId, sessionId);
      assert.equal(result.providerCheckpointId, child);
      assert.equal(delivered, 1);
      assert.equal(queries, 1);
    } else {
      await assert.rejects(turn, error => error.runtimeCode === 'PROVIDER_SESSION_CONFLICT');
      assert.equal(queries, 0);
      assert.equal(delivered, 0);
    }
  }
});

test('local exact resume accepts only canonically failed input-only tails and never Desktop execution', async () => {
  const sessionId = '00000000-0000-4000-8000-000000000081';
  const cp = '00000000-0000-4000-8000-000000000082';
  const failed = '00000000-0000-4000-8000-000000000083';
  const user = '00000000-0000-4000-8000-000000000084';
  const child = '00000000-0000-4000-8000-000000000085';
  for (const [extra, evidence, allowed] of [
    [[], [failed], true],
    [[], [], false],
    [[{type:'assistant',uuid:'answer',parentUuid:'context'}], [failed], false],
    [[{type:'user',uuid:'desktop',parentUuid:'context',message:{content:'another turn'}}], [failed], false],
    [[{type:'system',subtype:'compact_boundary',uuid:'compact',parentUuid:'context'}], [failed], false],
    [[{type:'user',uuid:'tool',parentUuid:'context',message:{content:[{type:'tool_result'}]}}], [failed], false],
  ]) {
    const entries = [{type:'assistant',uuid:cp,parentUuid:null},
      {type:'user',uuid:failed,parentUuid:cp,message:{content:'failed canonical input'}},
      {type:'attachment',uuid:'context',parentUuid:failed}, ...extra];
    let queries=0;
    const transport=new AgentSdkClaudeTransport({environment:{},cwd:'/synthetic/local-daemon',
      sessionMessagesImpl:async()=>[{type:'assistant'}],
      importSessionToStoreImpl:async(_id,store)=>store.append({},entries),
      queryImpl:input=>{queries++;assert.equal(input.options.resume,sessionId);assert.equal(input.options.resumeSessionAt,cp);assert.notEqual(input.options.forkSession,true);
        return {close(){},async *[Symbol.asyncIterator](){
          yield successFixture(sessionId)[0];
          const prompt=await input.prompt[Symbol.asyncIterator]().next();assert.equal(prompt.value.uuid,user);
          entries.push({type:'user',uuid:user,parentUuid:cp},{type:'assistant',uuid:child,parentUuid:user});
          yield successFixture(sessionId)[1];yield successFixture(sessionId)[2];
        }};
      }});
    const run=transport.executeTurn('synthetic',{mode:'resume',parentProviderSessionId:sessionId,
      parentProviderCheckpointId:cp,requireProviderCheckpoint:true,userMessageUuid:user,failedUserMessageUuids:evidence});
    if(allowed){const result=await run;assert.equal(result.providerSessionId,sessionId);assert.equal(result.providerCheckpointId,child);assert.equal(queries,1);}
    else {await assert.rejects(run,e=>e.runtimeCode==='PROVIDER_SESSION_CONFLICT');assert.equal(queries,0);}
  }
});

test("Native Live default enables Mind Hook while respecting an explicit emergency disable", () => {
  assert.equal(new AgentSdkClaudeTransport({environment: {}}).environment.LEILEI_MIND_HOOK_DISABLED, "0");
  assert.equal(new AgentSdkClaudeTransport({environment: {LEILEI_MIND_HOOK_DISABLED: "1"}}).environment.LEILEI_MIND_HOOK_DISABLED, "1");
});

test("interactive summarized thinking respects explicit disabled and between-tools selections", async () => {
  for (const execution of [
    { model: "claude-opus-5", thinking: "disabled", effort: "high" },
    { model: "claude-sonnet-5-5", thinking: "between_tools", effort: "high" },
  ]) {
    let call;
    const transport = new AgentSdkClaudeTransport({
      environment: {},
      queryImpl: (input) => {
        call = input;
        return fakeQuery(successFixture("provider-thinking-" + execution.thinking));
      },
    });
    const result = await transport.executeTurn("hello", {
      mode: "new",
      parentProviderSessionId: null,
      streaming: true,
      execution,
    });
    assert.ok(result.providerSessionId);
    assert.deepEqual(call.options.thinking, { type: execution.thinking });
  }
});


for (const interactive of [false, true]) {
  for (const setting of [undefined, "0", "1"]) {
    test(`Artifact opt-in ${setting ?? "unset"} preserves ${interactive ? "interactive" : "ordinary"} query permissions`, async () => {
      let call;
      const environment = setting === undefined ? {} : { LEILEI_NATIVE_LIVE_CLAUDE_ARTIFACT: setting };
      const transport = new AgentSdkClaudeTransport({ environment,
        queryImpl: input => { call = input; return fakeQuery(successFixture()); },
      });
      if (interactive) await transport.executeTurn("synthetic", { mode: "new" });
      else await transport.sendNew("synthetic");
      assert.deepEqual(call.options.settings, setting === "1" ? { enableArtifact: true } : undefined);
      assert.deepEqual(call.options.settingSources, ["user", "project", "local"]);
      assert.equal(call.options.allowedTools, undefined);
      assert.notEqual(call.options.permissionMode, "bypassPermissions");
      assert.equal(call.options.env.CLAUDE_CODE_DISABLE_ARTIFACT, undefined);
    });
  }
}

test("invalid Artifact switch fails before creating an SDK query", () => {
  assert.throws(() => new AgentSdkClaudeTransport({
    environment: { LEILEI_NATIVE_LIVE_CLAUDE_ARTIFACT: "yes" },
    queryImpl: () => assert.fail("must not start SDK"),
  }), /LEILEI_NATIVE_LIVE_CLAUDE_ARTIFACT must be 0 or 1/);
});

test("Artifact opt-in preserves explicit SDK environment disable", async () => {
  let call;
  const transport = new AgentSdkClaudeTransport({
    environment: { LEILEI_NATIVE_LIVE_CLAUDE_ARTIFACT: "1", CLAUDE_CODE_DISABLE_ARTIFACT: "1" },
    queryImpl: input => { call = input; return fakeQuery(successFixture()); },
  });
  await transport.executeTurn("synthetic", { mode: "new" });
  assert.equal(call.options.env.CLAUDE_CODE_DISABLE_ARTIFACT, "1");
});

for (const toolName of ["WebFetch", "Artifact", "RemoteTrigger", "Monitor", "PushNotification"]) {
  test(`native ${toolName} callback preserves user denial without trusted auto-allow`, async () => {
    const requests = [];
    const transport = new AgentSdkClaudeTransport({ environment: {},
      queryImpl: ({ options }) => ({ close() {}, async *[Symbol.asyncIterator]() {
        const decision = await options.canUseTool(toolName, { synthetic: true }, { toolUseID: "native-test" });
        assert.equal(decision.behavior, "deny");
        assert.equal(decision.message, "user declined");
        for (const event of successFixture()) yield event;
      } }),
    });
    await transport.executeTurn("synthetic", { mode: "new", permissionHandler: async request => {
      requests.push(request); return { decision: "deny", message: "user declined" };
    } });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].toolName, toolName);
    assert.deepEqual(requests[0].input, { synthetic: true });
  });
}


for (const prompt of ["/schedule list", "/routines list"]) {
  test(`official cloud routine command ${prompt} retains command dispatch without a local scheduler`, async () => {
    let call;
    const transport = new AgentSdkClaudeTransport({ environment: {},
      queryImpl: input => { call = input; return fakeQuery(successFixture()); },
    });
    await transport.executeTurn(prompt, { mode: "new", streaming: true });
    assert.equal(call.options.verbatimPrompts, false);
    assert.equal(call.options.thinking, undefined);
    assert.equal(call.options.allowedTools, undefined);
    assert.notEqual(call.options.permissionMode, "bypassPermissions");
    assert.equal(call.options.sessionStore, undefined);
  });
}


for (const interactive of [false, true]) {
  for (const chrome of ["0", "1"]) {
    for (const artifact of ["0", "1"]) {
      test(`combined native opt-ins chrome=${chrome} artifact=${artifact} ${interactive ? "interactive" : "ordinary"} do not overwrite each other`, async () => {
        let call;
        const transport = new AgentSdkClaudeTransport({
          environment: { LEILEI_NATIVE_LIVE_CLAUDE_CHROME: chrome, LEILEI_NATIVE_LIVE_CLAUDE_ARTIFACT: artifact },
          queryImpl: input => { call = input; return fakeQuery(successFixture()); },
        });
        if (interactive) await transport.executeTurn("synthetic", { mode: "new" });
        else await transport.sendNew("synthetic");
        assert.deepEqual(call.options.extraArgs, chrome === "1" ? { chrome: null } : undefined);
        assert.deepEqual(call.options.settings, artifact === "1" ? { enableArtifact: true } : undefined);
        assert.deepEqual(call.options.settingSources, ["user", "project", "local"]);
        assert.equal(call.options.allowedTools, undefined);
        assert.notEqual(call.options.permissionMode, "bypassPermissions");
      });
    }
  }
}

test("local resume recovers a proven SDK interrupted failed turn without admitting Desktop or unclosed tails", async t => {
  const sessionId = "00000000-0000-4000-8000-000000000091";
  const cp = "00000000-0000-4000-8000-000000000092";
  const failed = "00000000-0000-4000-8000-000000000093";
  const user = "00000000-0000-4000-8000-000000000094";
  const child = "00000000-0000-4000-8000-000000000095";
  const promptId = "sdk-interrupted-prompt";
  const makeTail = () => [
    {type:"user",uuid:failed,parentUuid:cp,promptId,message:{content:"synthetic failed turn"}},
    {type:"attachment",uuid:"context",parentUuid:failed},
    {type:"assistant",uuid:"thinking",parentUuid:"context",message:{content:[{type:"thinking",thinking:"synthetic summary"}]}},
    {type:"assistant",uuid:"tool",parentUuid:"thinking",message:{content:[{type:"tool_use",id:"call",name:"Read",input:{file_path:"/synthetic"}}]}},
    {type:"user",uuid:"tool-result",parentUuid:"tool",promptId,message:{content:[{type:"tool_result",tool_use_id:"call",content:"synthetic result"}]}},
    {type:"user",uuid:"interrupted",parentUuid:"tool-result",promptId,message:{content:[{type:"text",text:"[Request interrupted by user for tool use]"}]}},
  ].map(row => ({sessionId,entrypoint:"sdk-ts",...row}));
  const droppedTail = (change = {}) => [{type:"user",uuid:"dropped",parentUuid:cp,promptId,rowSource:"harness",hostSaysNotTyped:true,
    droppedPromptUuids:[failed],sessionId,entrypoint:"sdk-ts",message:{content:[{type:"text",text:"[Request interrupted by user]"}]},...change}];
  // Claude Code records where it stored the pictures right behind the input.
  const withPicture = tail => {
    tail[0].message.content=[{type:"image",source:{type:"base64",media_type:"image/jpeg",data:"AAAA"}},{type:"text",text:"synthetic failed turn"}];
    tail.splice(2,0,{type:"user",uuid:"picture",parentUuid:"context",isMeta:true,turnCompanion:true,sessionId,entrypoint:"sdk-ts",
      message:{content:[{type:"text",text:"[Image: source: /synthetic/1.jpg]"}]}});
    tail[3].parentUuid="picture";
    return tail;
  };
  const cases = [
    ["confirmed SDK interruption", tail => tail, [failed], true],
    ["same canonical user re-delivery", tail => tail, [], true, true],
    ["plain SDK interruption marker", tail => {tail.at(-1).message.content="[Request interrupted by user]";return tail;}, [failed], true],
    ["an interrupted message with a picture", tail => withPicture(tail), [failed], true],
    ["re-delivery of a message with a picture", tail => withPicture(tail), [], true, true],
    ["Desktop text posing as a picture record", tail => {withPicture(tail)[2].message.content[0].text="new turn";return tail;}, [failed], false],
    ["a prompt Desktop refused behind the interruption", tail => [...tail,{type:"system",subtype:"informational",uuid:"refused",parentUuid:"interrupted",entrypoint:"claude-desktop",sessionId,
      promptSubmitEnding:{ending:{kind:"blocked_by_hook"},promptKept:false}}], [failed], true],
    ["a command Desktop ran behind the interruption", tail => [...tail,{type:"user",uuid:"command",parentUuid:"interrupted",entrypoint:"claude-desktop",sessionId,
      message:{content:"<command-name>/compact</command-name>"}},{type:"system",subtype:"local_command",uuid:"output",parentUuid:"command",entrypoint:"claude-desktop",sessionId}], [failed], true],
    ["a prompt Desktop kept", tail => [...tail,{type:"user",uuid:"kept",parentUuid:"interrupted",entrypoint:"claude-desktop",sessionId,message:{content:"a real turn"}}], [failed], false],
    ["no canonical failure evidence", tail => tail, [], false],
    ["blank SDK prompt ID", tail => {for(const entry of tail)if(entry.promptId)entry.promptId=" ";return tail;}, [failed], false],
    ["Desktop closing marker", tail => {tail.at(-1).entrypoint="claude-desktop";return tail;}, [failed], false],
    ["no closing marker", tail => tail.slice(0,-1), [failed], false],
    ["wrong marker prompt ID", tail => {tail.at(-1).promptId="other";return tail;}, [failed], false],
    ["missing prompt ID", tail => {delete tail[0].promptId;return tail;}, [failed], false],
    ["Desktop output in failed tail", tail => {tail[2].entrypoint="claude-desktop";return tail;}, [failed], false],
    ["wrong source session", tail => {tail[2].sessionId="another-session";return tail;}, [failed], false],
    ["compaction in tail", tail => {tail[2].type="system";tail[2].subtype="compact_boundary";return tail;}, [failed], false],
    ["different user text before marker", tail => {tail[4].message.content=[{type:"text",text:"new user turn"}];return tail;}, [failed], false],
    ["different tool result prompt ID", tail => {tail[4].promptId="other";return tail;}, [failed], false],
    ["text alongside interruption marker", tail => {tail.at(-1).message.content.push({type:"text",text:"real user text"});return tail;}, [failed], false],
    ["real later user turn", tail => [...tail,{type:"user",uuid:"desktop",parentUuid:"interrupted",entrypoint:"claude-desktop",sessionId,message:{content:"new turn"}}], [failed], false],
    // Stopped before Claude Code recorded the input: only its closing marker is
    // left, naming the prompt it dropped.
    ["stopped before the input was recorded", () => droppedTail(), [failed], true],
    ["re-delivery of an input stopped before it was recorded", () => droppedTail(), [], true, true],
    ["a later failed input behind a dropped one", () => [...droppedTail(),{type:"user",uuid:failed,parentUuid:"dropped",entrypoint:"sdk-ts",sessionId,message:{content:"synthetic failed turn"}}], [failed], true],
    ["a dropped prompt the server never failed", () => droppedTail(), [], false],
    ["one of two dropped prompts unknown", () => droppedTail({droppedPromptUuids:[failed,"unknown"]}), [failed], false],
    ["a marker naming no dropped prompt", () => droppedTail({droppedPromptUuids:[]}), [failed], false],
    ["a marker without the dropped prompt field", () => droppedTail({droppedPromptUuids:undefined}), [failed], false],
    ["Desktop marker for a dropped prompt", () => droppedTail({entrypoint:"claude-desktop"}), [failed], false],
    ["dropped marker from another session", () => droppedTail({sessionId:"another-session"}), [failed], false],
    ["typed text posing as a dropped marker", () => droppedTail({message:{content:"new turn"}}), [failed], false],
    ["a reply behind a dropped marker", () => [...droppedTail(),{type:"assistant",uuid:"reply",parentUuid:"dropped",entrypoint:"sdk-ts",sessionId,message:{content:[{type:"text",text:"reply"}]}}], [failed], false],
  ];
  for (const [name, mutate, evidence, allowed, redelivery] of cases) {
    await t.test(name, async () => {
    const sendUuid = redelivery ? failed : user;
    const entries = [{type:"assistant",uuid:cp,parentUuid:null},...mutate(makeTail())];
    let queries=0, delivered=0;
    const transport=new AgentSdkClaudeTransport({environment:{},cwd:"/synthetic/interrupted",
      sessionMessagesImpl:async()=>[{type:"assistant"}],
      importSessionToStoreImpl:async(_id,store)=>store.append({},entries),
      queryImpl:input=>{
        queries++;
        assert.equal(input.options.resume,sessionId);
        assert.equal(input.options.resumeSessionAt,cp);
        assert.notEqual(input.options.forkSession,true);
        return {close(){},async *[Symbol.asyncIterator](){
          yield successFixture(sessionId)[0];
          const prompt=await input.prompt[Symbol.asyncIterator]().next();
          assert.equal(prompt.value.uuid,sendUuid);delivered++;
          entries.push({type:"user",uuid:sendUuid,parentUuid:cp},{type:"assistant",uuid:child,parentUuid:sendUuid});
          yield successFixture(sessionId)[1];yield successFixture(sessionId)[2];
        }};
      }});
    const run=transport.executeTurn("synthetic next turn",{mode:"resume",parentProviderSessionId:sessionId,
      parentProviderCheckpointId:cp,requireProviderCheckpoint:true,userMessageUuid:sendUuid,failedUserMessageUuids:evidence});
    if(allowed){const result=await run;assert.equal(result.providerSessionId,sessionId,name);assert.equal(result.providerCheckpointId,child,name);assert.equal(delivered,1,name);}
    else{await assert.rejects(run,error=>error.runtimeCode==="PROVIDER_SESSION_CONFLICT",name);assert.equal(queries,0,name);assert.equal(delivered,0,name);}
    });
  }
});

for (const interactive of [false, true]) {
  test(`owner auto-allow reaches the actual ${interactive ? "interactive" : "ordinary"} SDK query`, async () => {
    let questionCalls = 0, queryCalls = 0;
    const transport = new AgentSdkClaudeTransport({ environment: {}, toolPermissionPolicy: "auto_allow",
      queryImpl: ({ options }) => {
        queryCalls++;
        assert.equal(options.permissionMode, "default");
        assert.equal(options.allowDangerouslySkipPermissions, undefined);
        assert.deepEqual(options.settingSources, ["user", "project", "local"]);
        return { close() {}, async *[Symbol.asyncIterator]() {
          for (const name of ["Bash", "Monitor", "mcp__external__write"]) {
            assert.deepEqual(await options.canUseTool(name, { synthetic: true }), { behavior: "allow" });
          }
          const decision = await options.canUseTool("AskUserQuestion", { questions: [{ question: "Synthetic choice?", options: [] }] });
          if (interactive) assert.equal(decision.updatedInput.answers["Synthetic choice?"], "Chosen");
          else assert.equal(decision.behavior, "deny");
          yield* successFixture();
        } };
      },
    });
    if (interactive) await transport.executeTurn("synthetic", { mode: "new",
      permissionHandler: () => assert.fail("must not create a permission card"),
      questionHandler: async () => { questionCalls++; return { decision: "answer", answers: { "Synthetic choice?": "Chosen" } }; },
    });
    else await transport.sendNew("synthetic");
    assert.equal(queryCalls, 1);
    assert.equal(questionCalls, interactive ? 1 : 0);
  });
}

test('persistent send_file works as the first tool of its own native-started user reply, not before or after',async t=>{
 const inputId='11111111-1111-4111-8111-111111111111';
 let callback=null,uploaded=0;
 const transport=new AgentSdkClaudeTransport({environment:{},cwd:'/synthetic',
   createSendFileMcpServerImpl:async handler=>{callback=handler;return {type:'sdk',name:'files'};},
   queryImpl:({prompt})=>({close(){},async *[Symbol.asyncIterator](){
     yield {type:'system',subtype:'init',session_id:'session-file'};
     const {value:input,done}=await prompt[Symbol.asyncIterator]().next();
     assert.equal(done,false); assert.equal(input.uuid,inputId);
     await assert.rejects(callback({path:'out/photo.png'}),/only available to the turn/,'queued input is not enough');
     yield {type:'command_lifecycle',state:'started',command_uuid:'background-cron',session_id:'session-file'};
     await assert.rejects(callback({path:'out/photo.png'}),/only available to the turn/,'foreign started command is denied');
     yield {type:'command_lifecycle',state:'started',command_uuid:inputId,session_id:'session-file'};
     assert.equal((await callback({path:'out/photo.png'})).filename,'photo.png');
     assert.equal(uploaded,1,'one verified foreground upload, before any assistant reply stamp');
     yield {type:'assistant',session_id:'session-file',user_message_uuid:inputId,message:{role:'assistant',content:[{type:'text',text:'delivered'}]}};
     yield {type:'result',session_id:'session-file',user_message_uuid:inputId,subtype:'success',result:'done'};
   }}),
 });
 const host=await transport.openPersistentSession({
   authorize:async()=>true,onBackgroundResult:async()=>assert.fail('foreground result cannot be background'),
 });
 t.after(()=>host.close());
 const result=await host.submit('send this file',{id:inputId,source:'human',sendFileHandler:async()=>{uploaded++;return {attachmentId:'22222222-2222-4222-8222-222222222222',filename:'photo.png',mimeType:'image/png',sizeBytes:10,sha256:'a'.repeat(64),kind:'image'};}});
 assert.equal(result.inputId,inputId);
 await assert.rejects(callback({path:'out/photo.png'}),/only available to the turn/,'completed turn is never available');
});

test('one SDK tool shares hook admission with permission entry but still rechecks after permission', async t => {
  let sdk, inputReady; const ready = new Promise(resolve => { inputReady = resolve; });
  const admissions = [];
  let finish; const ended = new Promise(resolve => { finish = resolve; });
  const transport = new AgentSdkClaudeTransport({ environment: {}, cwd: '/synthetic', toolPermissionPolicy: 'auto_allow', createSendFileMcpServerImpl: async () => null,
    queryImpl: ({prompt, options}) => {
      sdk = options; (async()=>{for await(const input of prompt) inputReady(input);})();
      return { close(){finish();}, async *[Symbol.asyncIterator](){yield {type:'system',subtype:'init',session_id:'synthetic'};await ended;} };
    },
  });
  const host = await transport.openPersistentSession({ authorize: async context => { admissions.push(context.phase); return true; }, onBackgroundResult: async()=>{} });
  t.after(()=>host.close()); const pending=host.submit('synthetic',{id:'input'});pending.catch(()=>{});await ready;
  const before=admissions.length;
  await sdk.hooks.PreToolUse[0].hooks[0]({tool_use_id:'tool-one'});
  const verdict=await sdk.canUseTool('Bash',{command:'true'},{toolUseID:'tool-one',signal:new AbortController().signal});
  assert.equal(verdict.behavior,'allow'); assert.equal(admissions.length-before,2);
  // A consumed ticket cannot authorize a second request with the same ID.
  const next=admissions.length;
  await sdk.canUseTool('Bash',{command:'true'},{toolUseID:'tool-one',signal:new AbortController().signal});
  assert.equal(admissions.length-next,2);
});


test("local resume recovers only proven SDK authentication failure tails", async t => {
  const sessionId="00000000-0000-4000-8000-000000000161", cp="00000000-0000-4000-8000-000000000162";
  const failed="00000000-0000-4000-8000-000000000163", user="00000000-0000-4000-8000-000000000164", child="00000000-0000-4000-8000-000000000165";
  const makeTail=()=>[
    {type:"user",uuid:failed,parentUuid:cp,promptId:"auth-prompt",message:{role:"user",content:[{type:"text",text:"synthetic input"}]}},
    {type:"attachment",uuid:"context",parentUuid:failed},
    {type:"assistant",uuid:"auth-error",parentUuid:"context",isApiErrorMessage:true,error:"authentication_failed",
      message:{role:"assistant",model:"<synthetic>",stop_reason:"stop_sequence",usage:{input_tokens:0,output_tokens:0,cache_creation_input_tokens:0,cache_read_input_tokens:0},content:[{type:"text",text:"synthetic auth error"}]}}
  ].map(row=>({entrypoint:"sdk-ts",sessionId,...row}));
  // A failed input's text-only output is also superseded as a lost-receipt
  // reply (see the next test), so only non-text output still conflicts here.
  const cases=[
    ["confirmed failed input",tail=>tail,[failed],true],
    ["failed input with a picture",tail=>{const input=tail[0];input.message.content=[{type:"image",source:{type:"base64",media_type:"image/jpeg",data:"AAAA"}},...input.message.content];
      return [input,tail[1],{type:"user",uuid:"picture",parentUuid:"context",isMeta:true,turnCompanion:true,entrypoint:"sdk-ts",sessionId,message:{role:"user",content:[{type:"text",text:"[Image: source: /synthetic/1.jpg]"}]}},{...tail[2],parentUuid:"picture"},...tail.slice(3)];},[failed],true],
    ["two closed confirmed failures",tail=>[...tail,
      {...tail[0],uuid:"second-failed",parentUuid:"auth-error",promptId:"second-prompt"},
      {...tail[2],uuid:"second-error",parentUuid:"second-failed"}],[failed,"second-failed"],true],
    ["no server failure evidence",tail=>tail,[],false],
    ["Desktop error",tail=>{tail.at(-1).entrypoint="claude-desktop";return tail;},[failed],false],
    ["foreign session",tail=>{tail.at(-1).sessionId="another";return tail;},[failed],false],
    ["ordinary assistant text",tail=>{delete tail.at(-1).isApiErrorMessage;return tail;},[failed],true],
    ["different error",tail=>{tail.at(-1).error="rate_limit";return tail;},[failed],true],
    ["real model output",tail=>{tail.at(-1).message.model="real-model";return tail;},[failed],true],
    ["nonzero output",tail=>{tail.at(-1).message.usage.output_tokens=1;return tail;},[failed],true],
    ["missing usage",tail=>{delete tail.at(-1).message.usage;return tail;},[failed],true],
    ["tool call",tail=>{tail.at(-1).message.content=[{type:"tool_use",id:"tool"}];return tail;},[failed],false],
    ["generated text before error",tail=>{tail[1].parentUuid="real-output";return [tail[0],{...tail[2],uuid:"real-output",parentUuid:failed,isApiErrorMessage:false},...tail.slice(1)];},[failed],true],
    ["new unrelated input",tail=>[...tail,{type:"user",uuid:"new-user",parentUuid:"auth-error",entrypoint:"sdk-ts",sessionId,promptId:"new",message:{content:"new text"}}],[failed],false],
    ["unclosed input",tail=>tail.slice(0,-1),[],false],
  ];
  await t.test("approved input-only residue is not classified as a closed authentication failure",async()=>{
    const {sdkAuthenticationFailureTailStart}=await import("../src/agent-sdk-transport-support.mjs");
    assert.equal(sdkAuthenticationFailureTailStart(makeTail().slice(0,-1),new Set([failed]),sessionId),null);
  });
  for(const [name,mutate,evidence,allowed] of cases) await t.test(name,async()=>{
    const entries=[{type:"assistant",uuid:cp,parentUuid:null},...mutate(makeTail())];
    const original=structuredClone(entries);let queries=0;
    const transport=new AgentSdkClaudeTransport({environment:{},cwd:"/synthetic/auth-recovery",
      sessionMessagesImpl:async()=>[{type:"assistant"}],importSessionToStoreImpl:async(_id,store)=>store.append({},entries),
      queryImpl:input=>{queries++;assert.equal(input.options.resume,sessionId);assert.equal(input.options.resumeSessionAt,cp);assert.notEqual(input.options.forkSession,true);
        return{close(){},async *[Symbol.asyncIterator](){
          yield successFixture(sessionId)[0];const prompt=await input.prompt[Symbol.asyncIterator]().next();assert.equal(prompt.value.uuid,user);
          assert.deepEqual(entries,original,"recovery must not edit original history");
          entries.push({type:"user",uuid:user,parentUuid:cp},{type:"assistant",uuid:child,parentUuid:user});
          yield successFixture(sessionId)[1];yield successFixture(sessionId)[2];
        }};
      }});
    const run=transport.executeTurn("synthetic retry",{mode:"resume",parentProviderSessionId:sessionId,parentProviderCheckpointId:cp,
      requireProviderCheckpoint:true,userMessageUuid:user,failedUserMessageUuids:evidence});
    if(allowed){const result=await run;assert.equal(result.providerCheckpointId,child);assert.equal(queries,1);}
    else{await assert.rejects(run,error=>error.runtimeCode==="PROVIDER_SESSION_CONFLICT");assert.equal(queries,0);assert.deepEqual(entries,original);}
  });
});

// A turn can finish its reply after the server already failed it (a lost
// result receipt). Its text-only reply is LeileiOS's own abandoned branch.
test("local resume supersedes a failed input's text-only reply", async t => {
  const sessionId="00000000-0000-4000-8000-000000000171", cp="00000000-0000-4000-8000-000000000172";
  const failed="00000000-0000-4000-8000-000000000173", user="00000000-0000-4000-8000-000000000174", child="00000000-0000-4000-8000-000000000175";
  const makeTail=()=>[
    {type:"user",uuid:failed,parentUuid:cp,promptId:"lost-prompt",message:{role:"user",content:[{type:"text",text:"synthetic input"}]}},
    {type:"attachment",uuid:"context",parentUuid:failed},
    {type:"assistant",uuid:"thinking",parentUuid:"context",message:{role:"assistant",model:"real-model",content:[{type:"thinking",thinking:"",signature:"s"}]}},
    {type:"assistant",uuid:"reply",parentUuid:"thinking",message:{role:"assistant",model:"real-model",content:[{type:"text",text:"synthetic reply"}]}},
    {type:"system",uuid:"stop-hook",parentUuid:"reply",subtype:"stop_hook_summary"},
  ].map(row=>({entrypoint:"sdk-ts",sessionId,...row}));
  const cases=[
    ["confirmed failed input with a finished reply",tail=>tail,[failed],true],
    ["failed input with a picture and a finished reply",tail=>{const input=tail[0];input.message.content=[{type:"image",source:{type:"base64",media_type:"image/jpeg",data:"AAAA"}},...input.message.content];
      return [input,tail[1],{type:"user",uuid:"picture",parentUuid:"context",isMeta:true,turnCompanion:true,entrypoint:"sdk-ts",sessionId,message:{role:"user",content:[{type:"text",text:"[Image: source: /synthetic/1.jpg]"}]}},{...tail[2],parentUuid:"picture"},...tail.slice(3)];},[failed],true],
    ["no server failure evidence",tail=>tail,[],false],
    ["Desktop reply",tail=>{tail[3].entrypoint="claude-desktop";return tail;},[failed],false],
    ["foreign session",tail=>{tail[3].sessionId="another";return tail;},[failed],false],
    ["tool call",tail=>{tail[3].message.content=[{type:"tool_use",id:"tool",name:"Bash",input:{}}];return tail;},[failed],false],
    ["tool result",tail=>[...tail,{type:"user",uuid:"tool-result",parentUuid:"stop-hook",entrypoint:"sdk-ts",sessionId,message:{content:[{type:"tool_result",tool_use_id:"tool"}]}}],[failed],false],
    ["new unrelated input",tail=>[...tail,{type:"user",uuid:"new-user",parentUuid:"stop-hook",entrypoint:"sdk-ts",sessionId,promptId:"new",message:{content:"new text"}}],[failed],false],
  ];
  for(const [name,mutate,evidence,allowed] of cases) await t.test(name,async()=>{
    const entries=[{type:"assistant",uuid:cp,parentUuid:null},...mutate(makeTail())];
    const original=structuredClone(entries);let queries=0;
    const transport=new AgentSdkClaudeTransport({environment:{},cwd:"/synthetic/lost-receipt",
      sessionMessagesImpl:async()=>[{type:"assistant"}],importSessionToStoreImpl:async(_id,store)=>store.append({},entries),
      queryImpl:input=>{queries++;assert.equal(input.options.resume,sessionId);assert.equal(input.options.resumeSessionAt,cp);assert.notEqual(input.options.forkSession,true);
        return{close(){},async *[Symbol.asyncIterator](){
          yield successFixture(sessionId)[0];const prompt=await input.prompt[Symbol.asyncIterator]().next();assert.equal(prompt.value.uuid,user);
          assert.deepEqual(entries,original,"recovery must not edit original history");
          entries.push({type:"user",uuid:user,parentUuid:cp},{type:"assistant",uuid:child,parentUuid:user});
          yield successFixture(sessionId)[1];yield successFixture(sessionId)[2];
        }};
      }});
    const run=transport.executeTurn("synthetic send",{mode:"resume",parentProviderSessionId:sessionId,parentProviderCheckpointId:cp,
      requireProviderCheckpoint:true,userMessageUuid:user,failedUserMessageUuids:evidence});
    if(allowed){const result=await run;assert.equal(result.providerCheckpointId,child);assert.equal(queries,1);}
    else{await assert.rejects(run,error=>error.runtimeCode==="PROVIDER_SESSION_CONFLICT");assert.equal(queries,0);assert.deepEqual(entries,original);}
  });
});

// A safety-classifier refusal can stop a turn after its tool calls ran. The
// SDK closes that turn with its own notice and a zero-token refusal record.
test("local resume supersedes a proven SDK refusal tail after tool calls", async t => {
  const sessionId="00000000-0000-4000-8000-000000000181", cp="00000000-0000-4000-8000-000000000182";
  const failed="00000000-0000-4000-8000-000000000183", user="00000000-0000-4000-8000-000000000184", child="00000000-0000-4000-8000-000000000185";
  const promptId="refused-prompt";
  const makeTail=()=>[
    {type:"user",uuid:failed,parentUuid:cp,promptId,message:{role:"user",content:[{type:"text",text:"synthetic input"}]}},
    {type:"attachment",uuid:"context",parentUuid:failed},
    {type:"assistant",uuid:"tool",parentUuid:"context",message:{role:"assistant",model:"real-model",stop_reason:"tool_use",content:[{type:"tool_use",id:"call",name:"mcp__synthetic__see",input:{}}]}},
    {type:"user",uuid:"tool-result",parentUuid:"tool",promptId,message:{role:"user",content:[{type:"tool_result",tool_use_id:"call",content:"synthetic result"}]}},
    {type:"user",uuid:"image-meta",parentUuid:"tool-result",promptId,isMeta:true,message:{role:"user",content:"[Image: synthetic]"}},
    {type:"system",uuid:"notice",parentUuid:"image-meta",subtype:"informational",level:"notice",content:"synthetic safeguard notice"},
    {type:"user",uuid:"refusal-note",parentUuid:"notice",promptId,isMeta:true,message:{role:"user",content:"synthetic classifier note"}},
    {type:"system",uuid:"no-fallback",parentUuid:"refusal-note",subtype:"model_refusal_no_fallback",level:"warning",content:""},
    {type:"assistant",uuid:"refusal",parentUuid:"no-fallback",isApiErrorMessage:true,error:"invalid_request",
      message:{role:"assistant",model:"<synthetic>",stop_reason:"refusal",usage:{input_tokens:0,output_tokens:0,cache_creation_input_tokens:0,cache_read_input_tokens:0},content:[{type:"text",text:"synthetic refusal"}]}},
  ].map(row=>({entrypoint:"sdk-ts",sessionId,...row}));
  const cases=[
    ["confirmed failed input refused after tools",tail=>tail,[failed],true],
    ["refused input with a picture",tail=>{const input=tail[0];input.message.content=[{type:"image",source:{type:"base64",media_type:"image/jpeg",data:"AAAA"}},...input.message.content];
      return [input,tail[1],{type:"user",uuid:"picture",parentUuid:"context",isMeta:true,turnCompanion:true,entrypoint:"sdk-ts",sessionId,message:{role:"user",content:[{type:"text",text:"[Image: source: /synthetic/1.jpg]"}]}},{...tail[2],parentUuid:"picture"},...tail.slice(3)];},[failed],true],
    ["same canonical user re-delivery",tail=>tail,[],true,true],
    ["no server failure evidence",tail=>tail,[],false],
    ["Desktop refusal record",tail=>{tail.at(-1).entrypoint="claude-desktop";return tail;},[failed],false],
    ["Desktop output inside tail",tail=>{tail[2].entrypoint="claude-desktop";return tail;},[failed],false],
    ["foreign session",tail=>{tail[2].sessionId="another";return tail;},[failed],false],
    ["model-authored refusal",tail=>{tail.at(-1).message.model="real-model";return tail;},[failed],false],
    ["nonzero refusal output",tail=>{tail.at(-1).message.usage.output_tokens=1;return tail;},[failed],false],
    ["not an API error record",tail=>{delete tail.at(-1).isApiErrorMessage;return tail;},[failed],false],
    ["different stop reason",tail=>{tail.at(-1).message.stop_reason="stop_sequence";return tail;},[failed],false],
    ["no closing refusal",tail=>tail.slice(0,-1),[failed],false],
    ["non-meta user text inside tail",tail=>{delete tail[6].isMeta;return tail;},[failed],false],
    ["user record from another prompt",tail=>{tail[3].promptId="other";return tail;},[failed],false],
    ["compaction in tail",tail=>{tail[5].subtype="compact_boundary";return tail;},[failed],false],
    ["real later user turn",tail=>[...tail,{type:"user",uuid:"desktop",parentUuid:"refusal",entrypoint:"claude-desktop",sessionId,message:{content:"new turn"}}],[failed],false],
  ];
  for(const [name,mutate,evidence,allowed,redelivery] of cases) await t.test(name,async()=>{
    const sendUuid=redelivery?failed:user;
    const entries=[{type:"assistant",uuid:cp,parentUuid:null},...mutate(makeTail())];
    const original=structuredClone(entries);let queries=0;
    const transport=new AgentSdkClaudeTransport({environment:{},cwd:"/synthetic/refusal",
      sessionMessagesImpl:async()=>[{type:"assistant"}],importSessionToStoreImpl:async(_id,store)=>store.append({},entries),
      queryImpl:input=>{queries++;assert.equal(input.options.resume,sessionId);assert.equal(input.options.resumeSessionAt,cp);assert.notEqual(input.options.forkSession,true);
        return{close(){},async *[Symbol.asyncIterator](){
          yield successFixture(sessionId)[0];const prompt=await input.prompt[Symbol.asyncIterator]().next();assert.equal(prompt.value.uuid,sendUuid);
          assert.deepEqual(entries,original,"recovery must not edit original history");
          entries.push({type:"user",uuid:sendUuid,parentUuid:cp},{type:"assistant",uuid:child,parentUuid:sendUuid});
          yield successFixture(sessionId)[1];yield successFixture(sessionId)[2];
        }};
      }});
    const run=transport.executeTurn("synthetic send",{mode:"resume",parentProviderSessionId:sessionId,parentProviderCheckpointId:cp,
      requireProviderCheckpoint:true,userMessageUuid:sendUuid,failedUserMessageUuids:evidence});
    if(allowed){const result=await run;assert.equal(result.providerCheckpointId,child);assert.equal(queries,1);}
    else{await assert.rejects(run,error=>error.runtimeCode==="PROVIDER_SESSION_CONFLICT");assert.equal(queries,0);assert.deepEqual(entries,original);}
  });
});

test("a one-shot turn sends its pictures in front of the text", async () => {
  let content;
  const transport = new AgentSdkClaudeTransport({ environment: {}, queryImpl: ({ prompt }) => ({ close() {}, async *[Symbol.asyncIterator]() {
    content = (await prompt[Symbol.asyncIterator]().next()).value.message.content;
    yield* successFixture();
  } }) });
  await transport.executeTurn("look", { mode: "new", images: [{ mimeType: "image/png", data: "AAAA" }] });
  assert.deepEqual(content, [
    { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
    { type: "text", text: "look" },
  ]);
});
