"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createCommandDispatcher } = require("./dispatcher.js");

function createClock() {
  let now = 0;
  let next = 1;
  const tasks = new Map();
  return {
    setTimeout(callback, milliseconds) {
      const id = next;
      next += 1;
      tasks.set(id, { callback, at: now + milliseconds });
      return id;
    },
    clearTimeout(id) {
      tasks.delete(id);
    },
    advance(milliseconds) {
      now += milliseconds;
      for (const [id, task] of Array.from(tasks.entries())) {
        if (task.at <= now) {
          tasks.delete(id);
          task.callback();
        }
      }
    },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function settle() {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

test("dispatcher previews, delays Saving, awaits refresh and suppresses duplicate dispatch", async () => {
  const clock = createClock();
  const calls = [];
  const refreshGate = deferred();
  const previewGate = deferred();
  let retryCounter = 0;
  const dispatcher = createCommandDispatcher({
    rpc: async (method, params) => {
      calls.push({ method, params });
      if (method === "command.preview") {
        await previewGate.promise;
        return { command: "node.complete", changed: true };
      }
      if (method === "node.complete") return { changed: true, revision: "rev-2" };
      throw new Error(`unexpected ${method}`);
    },
    setTimeout: (callback, milliseconds) => clock.setTimeout(callback, milliseconds),
    clearTimeout: (id) => clock.clearTimeout(id),
    createRetryKey: () => `key-${(retryCounter += 1)}`,
  });
  const states = [];
  const intent = {
    command: "node.complete",
    targetId: "task-1",
    retryScope: "scope-1",
    params: { id: "task-1", expected_revisions: { "tasks.org": "rev-1" } },
    actorLabel: "tester",
    refresh: async () => {
      await refreshGate.promise;
      return true;
    },
    onState: (state) => states.push(state.phase),
  };

  const first = dispatcher.dispatch(intent);
  assert.deepEqual(states, ["pending"]);
  assert.equal(dispatcher.isPending("node.complete:task-1"), true);
  const duplicate = await dispatcher.dispatch(intent);
  assert.equal(duplicate.kind, "suppressed");
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    method: "command.preview",
    params: {
      command: "node.complete",
      params: { id: "task-1", expected_revisions: { "tasks.org": "rev-1" } },
    },
  });

  clock.advance(299);
  assert.equal(states.includes("saving"), false);
  clock.advance(1);
  assert.equal(states.includes("saving"), true);

  previewGate.resolve();
  await settle();
  assert.equal(calls[1].method, "node.complete");
  assert.deepEqual(calls[1].params, {
    retry_scope: "scope-1",
    retry_key: "key-1",
    id: "task-1",
    expected_revisions: { "tasks.org": "rev-1" },
    actor_label: "tester",
  });
  const acknowledged = dispatcher.getState("node.complete:task-1");
  assert.equal(acknowledged.phase, "acknowledged");
  assert.equal(acknowledged.pending, true);
  assert.equal(acknowledged.acknowledged, true);
  assert.equal(acknowledged.refreshing, true);
  assert.equal(states.includes("confirmed"), false);

  refreshGate.resolve();
  const outcome = await first;
  assert.equal(outcome.kind, "confirmed");
  assert.equal(outcome.state.phase, "confirmed");
  assert.equal(outcome.state.pending, false);
  assert.equal(outcome.state.acknowledged, false);
  assert.equal(outcome.state.refreshing, false);
  assert.equal(outcome.state.reloadRequired, false);
  assert.deepEqual(states, ["pending", "saving", "acknowledged", "confirmed"]);
});

test("dispatcher treats an unchanged preview as confirmed after refresh without applying", async () => {
  const calls = [];
  const dispatcher = createCommandDispatcher({
    rpc: async (method) => {
      calls.push(method);
      if (method === "command.preview") {
        return { command: "node.edit_title", changed: false };
      }
      throw new Error("apply must not run for an unchanged preview");
    },
    refresh: null,
  });
  const outcome = await dispatcher.dispatch({
    command: "node.edit_title",
    targetId: "task-1",
    retryScope: "scope-1",
    params: { id: "task-1", expected_revision: "rev-1", title: "Same" },
    refresh: async () => true,
  });
  assert.equal(outcome.kind, "confirmed");
  assert.equal(outcome.result.changed, false);
  assert.deepEqual(calls, ["command.preview"]);
});

test("dispatcher fails instead of confirming when the refresh callback is missing", async () => {
  const calls = [];
  const phases = [];
  const dispatcher = createCommandDispatcher({
    rpc: async (method) => {
      calls.push(method);
      if (method === "command.preview") {
        return { command: "node.edit_title", changed: true };
      }
      return { changed: true, revision: "rev-2" };
    },
    createRetryKey: () => "key-1",
  });
  const outcome = await dispatcher.dispatch({
    command: "node.edit_title",
    targetId: "task-1",
    retryScope: "scope-1",
    params: { id: "task-1", expected_revision: "rev-1", title: "Draft" },
    onState: (state) => phases.push(state.phase),
  });
  assert.equal(outcome.kind, "refresh-failed");
  assert.equal(outcome.stage, "refresh");
  assert.match(outcome.error.message, /refresh callback is required/);
  assert.equal(outcome.state.phase, "refresh-failed");
  assert.equal(outcome.state.pending, false);
  assert.equal(outcome.state.acknowledged, true);
  assert.equal(outcome.state.refreshing, false);
  assert.equal(outcome.state.reloadRequired, true);
  assert.equal(outcome.error.transport, false);
  assert.equal(phases.includes("confirmed"), false);
  assert.deepEqual(phases, ["pending", "acknowledged", "refresh-failed"]);
  assert.deepEqual(calls, ["command.preview", "node.edit_title"]);
});

test("dispatcher suppresses duplicate submits during delayed apply and never replays after a failed refresh", async () => {
  const calls = [];
  const applyGate = deferred();
  const phases = [];
  let refreshCalls = 0;
  let retryCounter = 0;
  const dispatcher = createCommandDispatcher({
    rpc: async (method, params) => {
      calls.push({ method, params });
      if (method === "command.preview") {
        return { command: "node.edit_title", changed: true };
      }
      if (method === "node.edit_title") {
        await applyGate.promise;
        return { changed: true, revision: "rev-2" };
      }
      throw new Error(`unexpected ${method}`);
    },
    createRetryKey: () => `key-${(retryCounter += 1)}`,
  });
  const intent = {
    command: "node.edit_title",
    targetId: "task-1",
    retryScope: "scope-1",
    params: { id: "task-1", expected_revision: "rev-1", title: "Draft" },
    refresh: async () => {
      refreshCalls += 1;
      return false;
    },
    onState: (state) => phases.push(state.phase),
  };

  const first = dispatcher.dispatch(intent);
  await settle();
  assert.equal(calls.filter((call) => call.method === "node.edit_title").length, 1);
  const duplicate = await dispatcher.dispatch(intent);
  assert.equal(duplicate.kind, "suppressed");
  assert.equal(calls.filter((call) => call.method === "node.edit_title").length, 1);
  assert.equal(dispatcher.getState("node.edit_title:task-1").phase, "pending");

  applyGate.resolve();
  const outcome = await first;
  assert.equal(outcome.kind, "refresh-failed");
  assert.equal(outcome.stage, "refresh");
  assert.equal(outcome.error.transport, false);
  assert.equal(outcome.state.phase, "refresh-failed");
  assert.equal(outcome.state.acknowledged, true);
  assert.equal(outcome.state.refreshing, false);
  assert.equal(outcome.state.reloadRequired, true);
  assert.equal(refreshCalls, 1);
  assert.deepEqual(phases, ["pending", "acknowledged", "refresh-failed"]);
  assert.equal(calls.filter((call) => call.method === "node.edit_title").length, 1);
  assert.equal(calls.filter((call) => call.method === "node.edit_title")[0].params.retry_key, "key-1");

  await settle();
  assert.equal(calls.filter((call) => call.method === "node.edit_title").length, 1);
  assert.equal(refreshCalls, 1);
});

test("dispatcher stale responses require reload and a later explicit attempt gets a fresh retry key", async () => {
  const applyKeys = [];
  let stale = true;
  let retryCounter = 0;
  const dispatcher = createCommandDispatcher({
    rpc: async (method, params) => {
      if (method === "command.preview") {
        return { command: "node.edit_title", changed: true };
      }
      applyKeys.push(params.retry_key);
      if (stale) {
        const error = new Error("files changed externally");
        error.code = -32003;
        throw error;
      }
      return { changed: true, revision: "rev-2" };
    },
    createRetryKey: () => `key-${(retryCounter += 1)}`,
  });
  const intent = {
    command: "node.edit_title",
    targetId: "task-1",
    retryScope: "scope-1",
    params: { id: "task-1", expected_revision: "rev-1", title: "Draft" },
    refresh: async () => true,
  };
  const refused = await dispatcher.dispatch(intent);
  assert.equal(refused.kind, "stale");
  assert.equal(refused.state.phase, "stale");
  assert.equal(refused.state.stale, true);
  assert.equal(refused.state.reloadRequired, true);
  assert.equal(refused.state.pending, false);
  assert.deepEqual(applyKeys, ["key-1"]);

  stale = false;
  const confirmed = await dispatcher.dispatch({
    ...intent,
    params: { id: "task-1", expected_revision: "rev-2", title: "Draft" },
  });
  assert.equal(confirmed.kind, "confirmed");
  assert.equal(confirmed.state.phase, "confirmed");
  assert.equal(confirmed.state.refreshing, false);
  assert.deepEqual(applyKeys, ["key-1", "key-2"]);
});

test("dispatcher clears a reconciled retry key when an unchanged preview confirms without apply", async () => {
  const applyKeys = [];
  let previewChanged = true;
  let loseApply = true;
  let retryCounter = 0;
  const dispatcher = createCommandDispatcher({
    rpc: async (method, params) => {
      if (method === "command.preview") {
        return { command: "node.edit_title", changed: previewChanged };
      }
      applyKeys.push(params.retry_key);
      if (loseApply) {
        loseApply = false;
        throw new Error("connection reset");
      }
      return { changed: true, revision: "rev-2" };
    },
    createRetryKey: () => `key-${(retryCounter += 1)}`,
  });
  const base = {
    command: "node.edit_title",
    targetId: "task-1",
    retryScope: "scope-1",
    params: { id: "task-1", expected_revision: "rev-1", title: "Draft" },
    refresh: async () => true,
  };

  const lost = await dispatcher.dispatch(base);
  assert.equal(lost.kind, "uncertain");
  assert.deepEqual(applyKeys, ["key-1"]);
  assert.equal(dispatcher.reconcile(), 1);

  previewChanged = false;
  const unchanged = await dispatcher.dispatch(base);
  assert.equal(unchanged.kind, "confirmed");
  assert.equal(unchanged.result.changed, false);
  assert.deepEqual(applyKeys, ["key-1"]);

  previewChanged = true;
  const retried = await dispatcher.dispatch(base);
  assert.equal(retried.kind, "confirmed");
  assert.deepEqual(applyKeys, ["key-1", "key-2"]);
});

test("dispatcher locks uncertain outcomes until reconcile and reuses the retry key only for the same intent", async () => {
  const calls = [];
  const states = [];
  let failures = 1;
  let retryCounter = 0;
  const dispatcher = createCommandDispatcher({
    rpc: async (method, params) => {
      calls.push({ method, params });
      if (method === "command.preview") {
        return { command: "node.edit_title", changed: true };
      }
      if (failures > 0) {
        failures -= 1;
        throw new Error("connection reset");
      }
      return { changed: true, revision: "rev-2" };
    },
    createRetryKey: () => `key-${(retryCounter += 1)}`,
  });
  const base = {
    command: "node.edit_title",
    targetId: "task-1",
    retryScope: "scope-1",
    params: { id: "task-1", expected_revision: "rev-1", title: "Draft" },
    refresh: async () => true,
    onState: (feedback) => states.push(feedback),
  };

  const lost = await dispatcher.dispatch(base);
  assert.equal(lost.kind, "uncertain");
  assert.equal(lost.state.phase, "uncertain");
  assert.equal(lost.state.reloadRequired, true);
  const blocked = await dispatcher.dispatch(base);
  assert.equal(blocked.kind, "blocked");
  const applyCalls = () => calls.filter((call) => call.method === "node.edit_title");
  assert.equal(applyCalls().length, 1);

  assert.equal(dispatcher.reconcile(), 1);
  const reconciled = states[states.length - 1];
  assert.equal(reconciled.phase, "uncertain");
  assert.equal(reconciled.reconciled, true);
  assert.equal(reconciled.pending, false);
  assert.equal(reconciled.reloadRequired, false);
  assert.equal(dispatcher.getState("node.edit_title:task-1").reloadRequired, false);
  assert.equal(dispatcher.reconcile(), 0);
  const retried = await dispatcher.dispatch(base);
  assert.equal(retried.kind, "confirmed");
  assert.equal(applyCalls().length, 2);
  assert.equal(applyCalls()[0].params.retry_key, "key-1");
  assert.equal(applyCalls()[1].params.retry_key, "key-1");

  failures = 1;
  const lostDifferent = await dispatcher.dispatch({
    ...base,
    params: { id: "task-1", expected_revision: "rev-2", title: "Next" },
  });
  assert.equal(lostDifferent.kind, "uncertain");
  dispatcher.reconcile();
  const next = await dispatcher.dispatch({
    ...base,
    params: { id: "task-1", expected_revision: "rev-2", title: "Next" },
  });
  assert.equal(next.kind, "confirmed");
  const allApplies = applyCalls();
  assert.equal(allApplies[allApplies.length - 2].params.retry_key, "key-2");
  assert.equal(allApplies[allApplies.length - 1].params.retry_key, "key-2");
});

test("reconcile clears reloadRequired and emits updated snapshots for stale, retry-conflict and refresh-failed states", async () => {
  const scenarios = [
    {
      name: "stale",
      rpc: async (method) => {
        if (method === "command.preview") return { command: "node.edit_title", changed: true };
        const error = new Error("files changed externally");
        error.code = -32003;
        throw error;
      },
      refresh: async () => true,
      expectedKind: "stale",
      expectedPhase: "stale",
      expectedRefreshes: 0,
    },
    {
      name: "retry-conflict",
      rpc: async (method) => {
        if (method === "command.preview") return { command: "node.edit_title", changed: true };
        const error = new Error("retry key reused for a different request");
        error.code = -32004;
        throw error;
      },
      refresh: async () => true,
      expectedKind: "retry-conflict",
      expectedPhase: "retry-conflict",
      expectedRefreshes: 0,
    },
    {
      name: "refresh-failed",
      rpc: async (method) => {
        if (method === "command.preview") return { command: "node.edit_title", changed: true };
        return { changed: true, revision: "rev-2" };
      },
      refresh: async () => false,
      expectedKind: "refresh-failed",
      expectedPhase: "refresh-failed",
      expectedRefreshes: 1,
    },
  ];

  for (const scenario of scenarios) {
    const states = [];
    let applyCalls = 0;
    let refreshCalls = 0;
    const dispatcher = createCommandDispatcher({
      rpc: async (method, params) => {
        if (method === "node.edit_title") applyCalls += 1;
        return scenario.rpc(method, params);
      },
    });
    const outcome = await dispatcher.dispatch({
      command: "node.edit_title",
      targetId: "task-1",
      retryScope: "scope-1",
      params: { id: "task-1", expected_revision: "rev-1", title: "Draft" },
      refresh: async () => {
        refreshCalls += 1;
        return scenario.refresh();
      },
      onState: (feedback) => states.push(feedback),
    });
    assert.equal(outcome.kind, scenario.expectedKind, scenario.name);
    assert.equal(outcome.state.reloadRequired, true, scenario.name);
    assert.equal(outcome.state.reconciled, false, scenario.name);
    const beforeReconcile = states.length;
    assert.equal(dispatcher.reconcile(), 1, scenario.name);
    assert.equal(states.length, beforeReconcile + 1, `${scenario.name} re-emits onState`);
    const reconciled = states[states.length - 1];
    assert.equal(reconciled.phase, scenario.expectedPhase, scenario.name);
    assert.equal(reconciled.reconciled, true, scenario.name);
    assert.equal(reconciled.reloadRequired, false, scenario.name);
    assert.equal(reconciled.pending, false, scenario.name);
    assert.equal(dispatcher.getState("node.edit_title:task-1").reloadRequired, false, scenario.name);
    assert.equal(dispatcher.reconcile(), 0, scenario.name);
    assert.equal(applyCalls, 1, `${scenario.name} never replays apply`);
    assert.equal(
      refreshCalls,
      scenario.expectedRefreshes,
      `${scenario.name} never replays refresh`
    );
  }
});

test("dispatcher scopes history retry keys by fingerprintKey and forgets them explicitly", async () => {
  const calls = [];
  let failures = 1;
  let retryCounter = 0;
  const dispatcher = createCommandDispatcher({
    rpc: async (method, params) => {
      calls.push({ method, params });
      if (failures > 0) {
        failures -= 1;
        throw new Error("connection reset");
      }
      return { changed: true, files: [] };
    },
    createRetryKey: () => `key-${(retryCounter += 1)}`,
  });
  const base = {
    command: "history.undo",
    key: "history",
    fingerprintKey: "undo:1",
    targetId: "history",
    preview: false,
    retryScope: "scope-1",
    params: {},
    refresh: async () => true,
  };
  const first = await dispatcher.dispatch(base);
  assert.equal(first.kind, "uncertain");
  assert.equal(dispatcher.hasRetry("history"), true);
  dispatcher.reconcile();
  const second = await dispatcher.dispatch({ ...base, fingerprintKey: "undo:2" });
  assert.equal(second.kind, "confirmed");
  assert.equal(dispatcher.hasRetry("history"), false);
  assert.equal(calls[0].params.retry_key, "key-1");
  assert.equal(calls[1].params.retry_key, "key-2");

  failures = 1;
  const third = await dispatcher.dispatch({ ...base, fingerprintKey: "undo:3" });
  assert.equal(third.kind, "uncertain");
  assert.equal(calls[2].params.retry_key, "key-3");
  assert.equal(dispatcher.forgetRetry("history"), true);
  dispatcher.reconcile();
  const fourth = await dispatcher.dispatch({ ...base, fingerprintKey: "undo:3" });
  assert.equal(fourth.kind, "confirmed");
  assert.equal(calls[3].params.retry_key, "key-4");
  assert.equal(dispatcher.forgetRetry("history"), false);
});

test("dispatcher falls back to direct apply once when command.preview is not registered", async () => {
  const calls = [];
  const dispatcher = createCommandDispatcher({
    rpc: async (method, params) => {
      calls.push({ method, params });
      if (method === "command.preview") {
        const error = new Error("method not found");
        error.code = -32601;
        throw error;
      }
      return { changed: true, revision: "rev-2" };
    },
    createRetryKey: () => "key-1",
  });
  const base = {
    command: "node.edit_title",
    targetId: "task-1",
    retryScope: "scope-1",
    params: { id: "task-1", expected_revision: "rev-1", title: "Draft" },
    refresh: async () => true,
  };
  const first = await dispatcher.dispatch(base);
  assert.equal(first.kind, "confirmed");
  assert.deepEqual(calls.map((call) => call.method), ["command.preview", "node.edit_title"]);
  calls.length = 0;
  const second = await dispatcher.dispatch({
    ...base,
    params: { id: "task-1", expected_revision: "rev-2", title: "Next" },
  });
  assert.equal(second.kind, "confirmed");
  assert.deepEqual(calls.map((call) => call.method), ["node.edit_title"]);
  assert.equal(dispatcher.hasPreviewSupport(), false);
});

test("dispatcher treats expired connection failures as ignored without uncertain state or retry", async () => {
  const expired = () => {
    const error = new Error("connection expired");
    error.name = "ExpiredConnection";
    error.expired = true;
    return error;
  };
  for (const stage of ["preview", "apply", "refresh"]) {
    const calls = [];
    const states = [];
    let refreshCalls = 0;
    let applied = 0;
    const dispatcher = createCommandDispatcher({
      rpc: async (method) => {
        calls.push(method);
        if (stage === "preview" && method === "command.preview") throw expired();
        if (method === "command.preview") return { command: "node.edit_title", changed: true };
        if (stage === "apply" && method === "node.edit_title") throw expired();
        return { changed: true, revision: "rev-2" };
      },
      createRetryKey: () => "key-1",
    });
    const outcome = await dispatcher.dispatch({
      command: "node.edit_title",
      targetId: "task-1",
      retryScope: "scope-1",
      params: { id: "task-1", expected_revision: "rev-1", title: "Draft" },
      onApplied: () => {
        applied += 1;
      },
      refresh: async () => {
        refreshCalls += 1;
        if (stage === "refresh") throw expired();
        return true;
      },
      onState: (feedback) => states.push(feedback.phase),
    });
    assert.equal(outcome.kind, "expired", stage);
    assert.equal(dispatcher.hasRetry("node.edit_title:task-1"), false, `${stage} retry`);
    assert.equal(states.includes("uncertain"), false, `${stage} uncertain emit`);
    assert.equal(states.includes("failed"), false, `${stage} failed emit`);
    assert.equal(states.includes("refresh-failed"), false, `${stage} refresh-failed emit`);
    assert.equal(states.includes("confirmed"), false, `${stage} confirmed emit`);
    assert.equal(refreshCalls, stage === "preview" || stage === "apply" ? 0 : 1, stage);
    assert.equal(applied, stage === "apply" || stage === "preview" ? 0 : 1, stage);
    if (stage === "preview") {
      assert.deepEqual(calls, ["command.preview"]);
    } else if (stage === "apply") {
      assert.deepEqual(calls, ["command.preview", "node.edit_title"]);
    } else {
      assert.deepEqual(calls, ["command.preview", "node.edit_title"]);
    }
    dispatcher.reset();
    assert.equal(dispatcher.isPending(), false, `${stage} reset clears pending`);
  }
});

test("dispatcher reset clears in-flight state and old results while preserving settled uncertain retry keys", async () => {
  let calls = [];
  let gateResolve;
  let mode = "uncertain";
  let retryCounter = 0;
  const states = [];
  const dispatcher = createCommandDispatcher({
    rpc: async (method, params) => {
      calls.push({ method, params });
      if (method === "command.preview") return { command: "node.edit_title", changed: true };
      if (mode === "uncertain") throw new TypeError("network error");
      if (mode === "pending" && method === "node.edit_title") {
        await new Promise((resolve) => {
          gateResolve = resolve;
        });
        return { changed: true, revision: "rev-2" };
      }
      return { changed: true };
    },
    createRetryKey: () => `key-${(retryCounter += 1)}`,
    savingDelayMs: 0,
  });
  const retryIntent = {
    command: "node.edit_title",
    targetId: "task-retry",
    retryScope: "scope-1",
    params: { id: "task-retry", expected_revision: "rev-1", title: "Draft" },
    refresh: async () => true,
  };
  const uncertain = await dispatcher.dispatch(retryIntent);
  assert.equal(uncertain.kind, "uncertain");
  assert.equal(dispatcher.hasRetry("node.edit_title:task-retry"), true);
  dispatcher.reconcile();

  mode = "pending";
  calls = [];
  const pending = dispatcher.dispatch({
    command: "node.edit_title",
    targetId: "task-inflight",
    retryScope: "scope-1",
    params: { id: "task-inflight", expected_revision: "rev-1", title: "Pending" },
    refresh: async () => true,
    onState: (state) => states.push(state.phase),
  });
  await settle();
  assert.equal(calls[1].method, "node.edit_title");
  assert.equal(dispatcher.isPending("node.edit_title:task-inflight"), true);
  assert.equal(dispatcher.isPending(), true);

  dispatcher.reset({ preserveSettled: true });
  assert.equal(dispatcher.isPending(), false);
  assert.equal(dispatcher.getState("node.edit_title:task-inflight"), null);
  assert.equal(dispatcher.hasRetry("node.edit_title:task-retry"), true);
  assert.equal(dispatcher.hasRetry("node.edit_title:task-inflight"), false);

  gateResolve();
  const expired = await pending;
  assert.equal(expired.kind, "expired");
  assert.equal(states.includes("acknowledged"), false);
  assert.equal(states.includes("confirmed"), false);
  assert.equal(states.includes("uncertain"), false);
  assert.equal(states.includes("failed"), false);

  mode = "confirmed";
  calls = [];
  const fresh = await dispatcher.dispatch({
    command: "node.edit_title",
    targetId: "task-fresh",
    retryScope: "scope-1",
    params: { id: "task-fresh", expected_revision: "rev-1", title: "Fresh" },
    refresh: async () => true,
  });
  assert.equal(fresh.kind, "confirmed");
  assert.equal(calls.map((call) => call.method).join(","), "command.preview,node.edit_title");

  dispatcher.dispose();
  assert.equal(dispatcher.hasRetry("node.edit_title:task-retry"), false);
});
