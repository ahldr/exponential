"use strict";

module.exports = (() => {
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

  function isExpiredFailure(error) {
    return Boolean(
      error &&
        (error.expired === true || error.name === "ExpiredConnection")
    );
  }

  function classifyFailure(error) {
    if (isExpiredFailure(error)) {
      return {
        expired: true,
        transport: false,
        code: null,
        message: error.message || "connection expired",
        data: null,
      };
    }
    if (error && typeof error.transport === "boolean") {
      return {
        transport: error.transport,
        code: typeof error.code === "number" ? error.code : null,
        message: error.message || "request failed",
        data: error.data || null,
      };
    }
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

  function localFailure(message) {
    const error = new Error(message);
    error.transport = false;
    return error;
  }

  function cloneState(state) {
    return { ...state };
  }

  function resolveText(value, args, fallback) {
    const resolved = typeof value === "function" ? value(...args) : value;
    return resolved === undefined || resolved === null ? fallback : String(resolved);
  }

  function resolveOptionalText(value, args) {
    const resolved = typeof value === "function" ? value(...args) : value;
    return resolved === undefined || resolved === null || resolved === "" ? null : String(resolved);
  }

  function createCommandFeedbackHandler(reporter, options) {
    const config = options || {};
    const call = (hook, ...args) => {
      const handler = config[hook];
      return typeof handler === "function" ? handler(...args) : undefined;
    };
    const politeFor = (phase) => {
      const polite = config.politeAnnouncements;
      if (typeof polite === "function") return Boolean(polite(phase));
      return Array.isArray(polite) && polite.includes(phase);
    };
    return function handleCommandFeedback(feedback) {
      if (!feedback || typeof feedback.phase !== "string") return;
      if (feedback.reconciled) {
        call("onReconciled", feedback);
        return;
      }
      const phase = feedback.phase;
      if (phase === "pending" || phase === "saving") {
        call("onPending", feedback, phase);
        return;
      }
      if (phase === "acknowledged") {
        call("onAcknowledged", feedback);
        return;
      }
      if (phase === "confirmed") {
        call("onConfirmed", feedback);
        return;
      }
      const error = feedback.error || {};
      const shared = {
        phase,
        transport: Boolean(error.transport),
        detail: error.message || "unknown error",
        error,
        message: "",
        announcement: "",
      };
      if (phase === "stale" || phase === "retry-conflict") {
        const fallback =
          phase === "stale"
            ? "This file changed. Reload to continue."
            : "This save key was already used for a different submission.";
        shared.message = resolveText(
          phase === "stale" ? config.staleMessage : config.retryConflictMessage,
          [feedback, shared],
          fallback
        );
        shared.announcement = resolveText(
          phase === "stale" ? config.staleAnnouncement : config.retryConflictAnnouncement,
          [feedback, shared],
          shared.message
        );
        call("beforeFailure", phase, feedback, shared);
        reporter.setStale(shared.message);
        const status = resolveOptionalText(
          phase === "stale" ? config.staleStatus : config.retryConflictStatus,
          [feedback, shared]
        );
        if (status) reporter.setStatus(status);
        if (politeFor(phase)) reporter.announce(shared.message);
        reporter.announceAssertive(shared.announcement);
        call("afterFailure", phase, feedback, shared);
        return;
      }
      if (phase === "uncertain") {
        shared.message = resolveText(
          config.uncertainMessage,
          [feedback, shared],
          "We couldn’t confirm the save. Check the file before trying again."
        );
        const activity = resolveText(config.activity, [feedback, shared], "save");
        const subject = resolveText(config.subject, [feedback, shared], "Save");
        call("beforeFailure", phase, feedback, shared);
        if (shared.transport) {
          reporter.disconnect();
          reporter.setStale(
            `Disconnected during ${activity}; the outcome is uncertain. Reconnect and reload before retrying. ${shared.message}`
          );
          reporter.setStatus(
            resolveText(
              config.uncertainTransportStatus,
              [feedback, shared],
              "Disconnected: network error"
            )
          );
        } else {
          reporter.setStale(
            `${subject} outcome is uncertain. Reload and inspect the vault before retrying; do not resubmit blindly. ${shared.message}`
          );
          reporter.setStatus(
            resolveText(
              config.uncertainStatus,
              [feedback, shared],
              `Connected — uncertain ${activity}`
            )
          );
        }
        if (politeFor(phase)) reporter.announce(shared.message);
        reporter.announceAssertive(shared.message);
        call("afterFailure", phase, feedback, shared);
        return;
      }
      if (phase === "refresh-failed") {
        shared.message = resolveText(
          config.refreshFailedMessage,
          [feedback, shared],
          "Save completed, but reloading the vault failed. Reload before editing."
        );
        shared.announcement = resolveText(
          config.refreshFailedAnnouncement,
          [feedback, shared],
          shared.message
        );
        call("beforeFailure", phase, feedback, shared);
        if (shared.transport) reporter.disconnect();
        reporter.setStale(shared.message);
        if (shared.transport) {
          reporter.setStatus(`Disconnected: ${shared.detail}`);
        } else if (reporter.isAuthRequired()) {
          reporter.setStatus("Disconnected: authentication required");
        } else if (!reporter.isConnected()) {
          reporter.setStatus(`Disconnected: ${shared.detail}`);
        } else {
          reporter.setStatus("Connected — reload failed");
        }
        if (politeFor(phase)) reporter.announce(shared.message);
        reporter.announceAssertive(shared.announcement);
        call("afterFailure", phase, feedback, shared);
        return;
      }
      if (phase === "failed") {
        shared.message = resolveText(
          config.failedMessage,
          [feedback, shared],
          `Save refused: ${shared.detail}`
        );
        call("beforeFailure", phase, feedback, shared);
        if (shared.transport) {
          reporter.disconnect();
          reporter.setStale(
            "Showing the last loaded vault data; it may be stale. Reconnect and reload before editing."
          );
          reporter.setStatus(`Disconnected: ${shared.detail}`);
        } else if (reporter.isConnected()) {
          const status = resolveOptionalText(config.failedStatus, [feedback, shared]);
          if (status) reporter.setStatus(status);
        }
        if (politeFor(phase)) reporter.announce(shared.message);
        reporter.announceAssertive(shared.message);
        call("afterFailure", phase, feedback, shared);
      }
    };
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
    const intents = new Map();
    const running = new Map();
    const retryAttempts = new Map();
    const timers = new Set();
    const stateGenerations = new WeakMap();
    let lifecycleGeneration = 0;
    let previewUnsupported = false;
    let attemptCounter = 0;

    function dispatchKey(intent) {
      return intent.key || `${intent.command}:${intent.targetId || ""}`;
    }

    function activeState(state) {
      return Boolean(state) && stateGenerations.get(state) === lifecycleGeneration;
    }

    function expiredOutcome(state) {
      clearSavingTimer(state);
      return { kind: "expired" };
    }

    function emit(intent, state) {
      const snapshot = cloneState(state);
      stateGenerations.set(snapshot, stateGenerations.get(state));
      if (!activeState(state)) return snapshot;
      states.set(state.key, snapshot);
      if (typeof intent.onState === "function") {
        intent.onState(snapshot);
      }
      return snapshot;
    }

    function update(intent, state, patch) {
      if (!activeState(state)) return cloneState(state);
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
        if (!activeState(state) || !state.pending || state.acknowledged) return;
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
      if (!activeState(state)) return { kind: "expired" };
      const snapshot = update(intent, state, {
        pending: false,
        savingVisible: false,
        refreshing: false,
        ...patch,
      });
      return { ...outcome, state: snapshot };
    }

    function acknowledge(intent, state, patch) {
      clearSavingTimer(state);
      if (!activeState(state)) return null;
      return update(intent, state, {
        phase: "acknowledged",
        pending: true,
        acknowledged: true,
        refreshing: true,
        savingVisible: false,
        reloadRequired: false,
        ...patch,
      });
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
          if (isExpiredFailure(error) || !activeState(state)) return expiredOutcome(state);
          const info = classifyFailure(error);
          if (info.expired) return expiredOutcome(state);
          if (!info.transport && info.code === -32601) {
            previewUnsupported = true;
            preview = null;
          } else if (!info.transport && info.code === -32003) {
            retryAttempts.delete(key);
            return finish(
              intent,
              state,
              {
                phase: "stale",
                stale: true,
                reloadRequired: true,
                error: info,
              },
              { kind: "stale", stage: "preview", error: info }
            );
          } else {
            return finish(
              intent,
              state,
              {
                phase: "failed",
                error: { ...info, stage: "preview" },
              },
              { kind: "failed", stage: "preview", error: info }
            );
          }
        }
        if (!activeState(state)) return expiredOutcome(state);
      }
      if (preview && preview.changed === false) {
        if (!activeState(state)) return expiredOutcome(state);
        retryAttempts.delete(key);
        if (!acknowledge(intent, state, { preview })) return expiredOutcome(state);
        try {
          await refreshAfterApply(intent, { changed: false }, preview);
        } catch (error) {
          if (isExpiredFailure(error) || !activeState(state)) return expiredOutcome(state);
          const info = classifyFailure(error);
          if (info.expired) return expiredOutcome(state);
          return finish(
            intent,
            state,
            {
              phase: "refresh-failed",
              acknowledged: true,
              reloadRequired: true,
              error: { ...info, stage: "refresh" },
            },
            { kind: "refresh-failed", stage: "refresh", error: info, result: { changed: false } }
          );
        }
        if (!activeState(state)) return expiredOutcome(state);
        const snapshot = finish(
          intent,
          state,
          {
            phase: "confirmed",
            acknowledged: false,
            result: { changed: false },
          },
          { kind: "confirmed" }
        );
        if (snapshot.kind === "expired") return snapshot;
        return { kind: "confirmed", result: { changed: false }, preview, state: snapshot.state };
      }

      if (!intent.retryScope) {
        if (!activeState(state)) return expiredOutcome(state);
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

      if (!activeState(state)) return expiredOutcome(state);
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
        if (isExpiredFailure(error) || !activeState(state)) return expiredOutcome(state);
        const info = classifyFailure(error);
        if (info.expired) return expiredOutcome(state);
        if (info.transport) {
          rememberUncertain(key, intent, retryKey, currentFingerprint);
          return finish(
            intent,
            state,
            {
              phase: "uncertain",
              uncertain: true,
              reloadRequired: true,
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
            {
              phase: "stale",
              stale: true,
              reloadRequired: true,
              error: info,
            },
            { kind: "stale", stage: "apply", error: info }
          );
        }
        if (info.code === -32004) {
          retryAttempts.delete(key);
          return finish(
            intent,
            state,
            {
              phase: "retry-conflict",
              reloadRequired: true,
              error: info,
            },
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
              uncertain: true,
              reloadRequired: true,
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
            error: { ...info, stage: "apply" },
          },
          { kind: "failed", stage: "apply", error: info }
        );
      }

      if (!activeState(state)) return expiredOutcome(state);
      retryAttempts.delete(key);
      if (!acknowledge(intent, state, { result })) return expiredOutcome(state);
      if (typeof intent.onApplied === "function") {
        intent.onApplied({ result, preview: preview || null });
      }
      if (!activeState(state)) return expiredOutcome(state);

      try {
        await refreshAfterApply(intent, result, preview);
      } catch (error) {
        if (isExpiredFailure(error) || !activeState(state)) return expiredOutcome(state);
        const info = classifyFailure(error);
        if (info.expired) return expiredOutcome(state);
        return finish(
          intent,
          state,
          {
            phase: "refresh-failed",
            acknowledged: true,
            reloadRequired: true,
            error: { ...info, stage: "refresh" },
          },
          { kind: "refresh-failed", stage: "refresh", error: info, result }
        );
      }

      if (!activeState(state)) return expiredOutcome(state);
      const confirmed = finish(
        intent,
        state,
        {
          phase: "confirmed",
          acknowledged: false,
          result,
        },
        { kind: "confirmed" }
      );
      if (confirmed.kind === "expired") return confirmed;
      return { kind: "confirmed", result, preview, state: confirmed.state };
    }

    async function refreshAfterApply(intent, result, preview) {
      if (typeof intent.refresh !== "function") {
        throw localFailure("refresh callback is required before confirming a command");
      }
      const refreshed = await intent.refresh({ result, preview: preview || null });
      if (refreshed === false) throw localFailure("refresh failed");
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
        refreshing: false,
        stale: false,
        uncertain: false,
        reconciled: false,
        reloadRequired: false,
        reusedKey: false,
        retryKey: null,
        preview: null,
        result: null,
        error: null,
        timer: null,
      };
      stateGenerations.set(state, lifecycleGeneration);
      intents.set(key, intent);
      emit(intent, state);
      const promise = run(intent, key, state).finally(() => {
        if (running.get(key) === promise) running.delete(key);
        if (activeState(state)) clearSavingTimer(state);
      });
      running.set(key, promise);
      return promise;
    }

    function reconcile(key) {
      const keys = key === undefined ? Array.from(states.keys()) : [key];
      let reconciled = 0;
      for (const entryKey of keys) {
        const state = states.get(entryKey);
        if (
          !state ||
          state.reconciled ||
          !["stale", "retry-conflict", "uncertain", "refresh-failed"].includes(state.phase)
        ) {
          continue;
        }
        state.reconciled = true;
        state.pending = false;
        state.reloadRequired = false;
        reconciled += 1;
        const intent = intents.get(entryKey);
        if (intent) {
          emit(intent, state);
        } else {
          states.set(entryKey, cloneState(state));
        }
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

    function reset(options) {
      const config = options || {};
      const preserveSettled = config.preserveSettled === true;
      const activeKeys = new Set(running.keys());
      for (const [key, state] of states) {
        if (state.pending) activeKeys.add(key);
      }
      lifecycleGeneration += 1;
      for (const timer of Array.from(timers)) cancelTimer(timer);
      timers.clear();
      for (const state of states.values()) state.timer = null;
      running.clear();
      if (preserveSettled) {
        for (const key of activeKeys) {
          states.delete(key);
          intents.delete(key);
          retryAttempts.delete(key);
        }
        for (const state of states.values()) {
          stateGenerations.set(state, lifecycleGeneration);
        }
      } else {
        states.clear();
        intents.clear();
        retryAttempts.clear();
      }
      previewUnsupported = false;
    }

    function dispose() {
      reset();
    }

    return {
      dispatch,
      reconcile,
      forgetRetry,
      hasRetry,
      getState,
      isPending,
      reset,
      dispose,
      hasPreviewSupport: () => !previewUnsupported,
    };
  }

  return {
    PREVIEW_METHOD,
    DEFAULT_SAVING_DELAY_MS,
    createCommandDispatcher,
    createCommandFeedbackHandler,
  };
})();
