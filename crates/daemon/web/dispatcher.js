"use strict";

(function attachExpDispatcher(root, factory) {
  const dispatcher = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = dispatcher;
  } else {
    root.ExponentialDispatcher = dispatcher;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function createDispatcherModule() {
  const PREVIEW_METHOD = "command.preview";
  const DEFAULT_SAVING_DELAY_MS = 300;

  function fingerprint(command, params, retryScope, fingerprintKey) {
    return JSON.stringify([
      command,
      params,
      retryScope,
      fingerprintKey === undefined || fingerprintKey === null ? null : String(fingerprintKey),
    ]);
  }

  function classifyFailure(error) {
    if (error && typeof error.code === "number") {
      return {
        transport: false,
        code: error.code,
        message: error.message || "request failed",
        data: error.data || null,
      };
    }
    return {
      transport: true,
      code: null,
      message: error && error.message ? error.message : "network error",
      data: null,
    };
  }

  function cloneState(state) {
    return { ...state };
  }

  function createCommandDispatcher(options) {
    const config = options || {};
    if (typeof config.rpc !== "function") {
      throw new Error("createCommandDispatcher requires an rpc function");
    }
    const rpc = config.rpc;
    const scheduleTimer =
      config.setTimeout || ((callback, milliseconds) => setTimeout(callback, milliseconds));
    const cancelTimer = config.clearTimeout || ((id) => clearTimeout(id));
    const createRetryKey =
      typeof config.createRetryKey === "function"
        ? config.createRetryKey
        : () => `retry-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const savingDelayMs = Number.isFinite(config.savingDelayMs)
      ? Math.max(0, config.savingDelayMs)
      : DEFAULT_SAVING_DELAY_MS;

    const states = new Map();
    const running = new Map();
    const retryAttempts = new Map();
    const timers = new Set();
    let previewUnsupported = false;
    let attemptCounter = 0;

    function dispatchKey(intent) {
      return intent.key || `${intent.command}:${intent.targetId || ""}`;
    }

    function emit(intent, state) {
      const snapshot = cloneState(state);
      states.set(state.key, snapshot);
      if (typeof intent.onState === "function") {
        intent.onState(snapshot);
      }
      return snapshot;
    }

    function update(intent, state, patch) {
      Object.assign(state, patch);
      return emit(intent, state);
    }

    function clearSavingTimer(state) {
      if (state.timer === null) return;
      cancelTimer(state.timer);
      timers.delete(state.timer);
      state.timer = null;
    }

    function startSavingTimer(intent, state) {
      if (savingDelayMs === 0) {
        state.savingVisible = true;
        update(intent, state, { phase: "saving", savingVisible: true });
        return;
      }
      const timer = scheduleTimer(() => {
        timers.delete(timer);
        state.timer = null;
        if (!state.pending || state.acknowledged) return;
        update(intent, state, { phase: "saving", savingVisible: true });
      }, savingDelayMs);
      state.timer = timer;
      timers.add(timer);
    }

    function retryKeyFor(intent, key) {
      const currentFingerprint = fingerprint(
        intent.command,
        intent.params,
        intent.retryScope,
        intent.fingerprintKey
      );
      const prior = retryAttempts.get(key);
      if (prior && prior.fingerprint === currentFingerprint) {
        return { retryKey: prior.retryKey, reused: true, fingerprint: currentFingerprint };
      }
      if (prior) retryAttempts.delete(key);
      return { retryKey: createRetryKey(), reused: false, fingerprint: currentFingerprint };
    }

    function rememberUncertain(key, intent, retryKey, currentFingerprint) {
      retryAttempts.set(key, {
        command: intent.command,
        params: intent.params,
        retryScope: intent.retryScope,
        retryKey,
        fingerprint: currentFingerprint,
      });
    }

    function forgetRetry(key) {
      return retryAttempts.delete(key);
    }

    function hasRetry(key) {
      return retryAttempts.has(key);
    }

    function finish(intent, state, patch, outcome) {
      clearSavingTimer(state);
      const snapshot = update(intent, state, patch);
      return { ...outcome, state: snapshot };
    }

    async function run(intent, key, state) {
      startSavingTimer(intent, state);
      let preview = null;
      if (intent.preview !== false && !previewUnsupported) {
        try {
          preview =
            typeof intent.previewRequest === "function"
              ? await intent.previewRequest({ rpc })
              : await rpc(PREVIEW_METHOD, {
                  command: intent.command,
                  params: intent.params,
                });
        } catch (error) {
          const info = classifyFailure(error);
          if (!info.transport && info.code === -32601) {
            previewUnsupported = true;
            preview = null;
          } else if (!info.transport && info.code === -32003) {
            return finish(
              intent,
              state,
              { phase: "stale", pending: false, stale: true, savingVisible: false, error: info },
              { kind: "stale", stage: "preview", error: info }
            );
          } else {
            return finish(
              intent,
              state,
              {
                phase: "failed",
                pending: false,
                savingVisible: false,
                error: { ...info, stage: "preview" },
              },
              { kind: "failed", stage: "preview", error: info }
            );
          }
        }
      }
      if (preview && preview.changed === false) {
        clearSavingTimer(state);
        retryAttempts.delete(key);
        update(intent, state, {
          preview,
          phase: "acknowledged",
          pending: true,
          acknowledged: true,
          savingVisible: false,
        });
        try {
          await refreshAfterApply(intent, { changed: false }, preview);
        } catch (error) {
          const info = classifyFailure(error);
          return finish(
            intent,
            state,
            {
              phase: "refresh-failed",
              pending: false,
              acknowledged: true,
              error: { ...info, stage: "refresh" },
            },
            { kind: "refresh-failed", stage: "refresh", error: info, result: { changed: false } }
          );
        }
        update(intent, state, {
          phase: "confirmed",
          pending: false,
          acknowledged: false,
          savingVisible: false,
          result: { changed: false },
        });
        return { kind: "confirmed", result: { changed: false, preview }, state: cloneState(state) };
      }

      if (!intent.retryScope) {
        return finish(
          intent,
          state,
          {
            phase: "failed",
            pending: false,
            savingVisible: false,
            error: {
              transport: false,
              code: -32602,
              message: "retry_scope is required before applying a command",
              data: null,
              stage: "preview",
            },
          },
          {
            kind: "failed",
            stage: "preview",
            error: { code: -32602, message: "retry_scope is required before applying a command" },
          }
        );
      }

      const { retryKey, reused, fingerprint: currentFingerprint } = retryKeyFor(intent, key);
      const applyParams = {
        retry_scope: intent.retryScope,
        retry_key: retryKey,
        ...intent.params,
      };
      if (intent.actorLabel) applyParams.actor_label = intent.actorLabel;
      state.preview = preview;
      state.retryKey = retryKey;
      state.reusedKey = reused;

      let result;
      try {
        result = await rpc(intent.command, applyParams);
      } catch (error) {
        const info = classifyFailure(error);
        if (info.transport) {
          rememberUncertain(key, intent, retryKey, currentFingerprint);
          return finish(
            intent,
            state,
            {
              phase: "uncertain",
              pending: false,
              savingVisible: false,
              uncertain: true,
              error: { ...info, stage: "apply" },
            },
            { kind: "uncertain", stage: "apply", error: info }
          );
        }
        if (info.code === -32003) {
          retryAttempts.delete(key);
          return finish(
            intent,
            state,
            { phase: "stale", pending: false, savingVisible: false, stale: true, error: info },
            { kind: "stale", stage: "apply", error: info }
          );
        }
        if (info.code === -32004) {
          retryAttempts.delete(key);
          return finish(
            intent,
            state,
            { phase: "retry-conflict", pending: false, savingVisible: false, error: info },
            { kind: "retry-conflict", stage: "apply", error: info }
          );
        }
        if (info.code === -32006 || info.code === -32007 || info.code === -32008) {
          rememberUncertain(key, intent, retryKey, currentFingerprint);
          return finish(
            intent,
            state,
            {
              phase: "uncertain",
              pending: false,
              savingVisible: false,
              uncertain: true,
              error: { ...info, stage: "apply" },
            },
            { kind: "uncertain", stage: "apply", error: info }
          );
        }
        retryAttempts.delete(key);
        return finish(
          intent,
          state,
          {
            phase: "failed",
            pending: false,
            savingVisible: false,
            error: { ...info, stage: "apply" },
          },
          { kind: "failed", stage: "apply", error: info }
        );
      }

      clearSavingTimer(state);
      retryAttempts.delete(key);
      update(intent, state, {
        phase: "acknowledged",
        pending: true,
        acknowledged: true,
        savingVisible: false,
        result,
      });
      if (typeof intent.onApplied === "function") {
        intent.onApplied({ result, preview: preview || null });
      }

      try {
        await refreshAfterApply(intent, result, preview);
      } catch (error) {
        const info = classifyFailure(error);
        return finish(
          intent,
          state,
          {
            phase: "refresh-failed",
            pending: false,
            acknowledged: true,
            error: { ...info, stage: "refresh" },
          },
          { kind: "refresh-failed", stage: "refresh", error: info, result }
        );
      }

      const snapshot = update(intent, state, {
        phase: "confirmed",
        pending: false,
        acknowledged: false,
        savingVisible: false,
        result,
      });
      return { kind: "confirmed", result, preview, state: snapshot };
    }

    async function refreshAfterApply(intent, result, preview) {
      if (typeof intent.refresh !== "function") {
        throw new Error("refresh callback is required before confirming a command");
      }
      const refreshed = await intent.refresh({ result, preview: preview || null });
      if (refreshed === false) throw new Error("refresh failed");
      return true;
    }

    function dispatch(intent) {
      if (!intent || typeof intent.command !== "string" || !intent.command) {
        return Promise.resolve({ kind: "failed", stage: "preview", error: { message: "command required" } });
      }
      const key = dispatchKey(intent);
      if (running.has(key)) {
        return Promise.resolve({ kind: "suppressed", state: cloneState(states.get(key)) });
      }
      const previous = states.get(key);
      if (previous && previous.phase === "uncertain" && !previous.reconciled) {
        return Promise.resolve({ kind: "blocked", state: cloneState(previous) });
      }
      attemptCounter += 1;
      const state = {
        key,
        attemptId: attemptCounter,
        command: intent.command,
        targetId: intent.targetId || null,
        phase: "pending",
        pending: true,
        savingVisible: false,
        acknowledged: false,
        stale: false,
        uncertain: false,
        reconciled: false,
        reusedKey: false,
        retryKey: null,
        preview: null,
        result: null,
        error: null,
        timer: null,
      };
      emit(intent, state);
      const promise = run(intent, key, state).finally(() => {
        running.delete(key);
        clearSavingTimer(state);
      });
      running.set(key, promise);
      return promise;
    }

    function reconcile(key) {
      const keys = key === undefined ? Array.from(states.keys()) : [key];
      let reconciled = 0;
      for (const entryKey of keys) {
        const state = states.get(entryKey);
        if (!state || state.phase !== "uncertain" || state.reconciled) continue;
        state.reconciled = true;
        state.pending = false;
        reconciled += 1;
      }
      return reconciled;
    }

    function getState(key) {
      const state = states.get(key);
      return state ? cloneState(state) : null;
    }

    function isPending(key) {
      if (key !== undefined) {
        const state = states.get(key);
        return Boolean(state && state.pending);
      }
      return Array.from(states.values()).some((state) => state.pending);
    }

    function dispose() {
      for (const timer of Array.from(timers)) cancelTimer(timer);
      timers.clear();
      for (const state of states.values()) state.timer = null;
      running.clear();
    }

    return {
      dispatch,
      reconcile,
      forgetRetry,
      hasRetry,
      getState,
      isPending,
      dispose,
      hasPreviewSupport: () => !previewUnsupported,
    };
  }

  return {
    PREVIEW_METHOD,
    DEFAULT_SAVING_DELAY_MS,
    createCommandDispatcher,
  };
});
