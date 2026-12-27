"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const Fields = require("./fields.js");

test("field validation mirrors the shared command bounds and timestamp normalization", () => {
  assert.deepEqual(Fields.validateFieldDraft("priority", "B"), { ok: true, value: "medium" });
  assert.equal(Fields.validateFieldDraft("priority", "").ok, false);
  assert.deepEqual(Fields.validateFieldDraft("energy", "low"), { ok: true, value: "low" });
  assert.match(Fields.validateFieldDraft("energy", "").error, /unsupported/);

  assert.deepEqual(Fields.validateFieldDraft("tags", " #ops, :next:  home "), {
    ok: true,
    tags: ["ops", "next", "home"],
  });
  assert.equal(Fields.validateFieldDraft("tags", "ok, ok").ok, false);
  assert.equal(Fields.validateFieldDraft("tags", "bad|tag").ok, false);
  assert.equal(Fields.validateFieldDraft("tags", "a".repeat(129)).ok, false);
  const many = Array.from({ length: 65 }, (_, index) => `t${index}`).join(" ");
  assert.equal(Fields.validateFieldDraft("tags", many).ok, false);

  assert.deepEqual(Fields.validateFieldDraft("effort", " 1:30 "), { ok: true, value: "1:30" });
  assert.equal(Fields.validateFieldDraft("effort", "1:60").ok, false);
  assert.equal(Fields.validateFieldDraft("effort", "").ok, false);
  assert.equal(Fields.validateFieldDraft("effort", "1234567:00").ok, false);

  assert.equal(
    Fields.validateFieldDraft("deadline", "tomorrow", { today: "2026-12-27" }).value,
    "<2026-12-28 Mon>"
  );
  assert.equal(
    Fields.validateFieldDraft("deadline", "today", { today: "2026-12-27" }).value,
    "<2026-12-27 Sun>"
  );
  assert.equal(
    Fields.validateFieldDraft("scheduled", "+3d", { today: "2026-12-27" }).value,
    "<2026-12-30 Wed>"
  );
  assert.equal(
    Fields.validateFieldDraft("deadline", "<2027-01-05 Tue 09:30>", { today: "2026-12-27" }).value,
    "<2027-01-05 Tue 09:30>"
  );
  assert.equal(Fields.validateFieldDraft("deadline", "", { today: "2026-12-27" }).ok, false);
  assert.equal(Fields.validateFieldDraft("deadline", "2026-02-30", { today: "2026-12-27" }).ok, false);

  assert.equal(Fields.validateFieldDraft("body", "line\n").ok, true);
  assert.equal(Fields.validateFieldDraft("body", "bad\u0000line").ok, false);
  assert.equal(Fields.validateFieldDraft("body", "x".repeat(32 * 1024 + 1)).ok, false);
  assert.equal(Fields.fieldLabel("tags"), "Labels");
  assert.equal(Fields.commandForField("body"), "node.edit_body");
});

test("energy command is registered and capability-gated like other field commands", () => {
  const Commands = require("./commands.js");
  const registry = Commands.createRegistry();
  const command = registry.get("node.set_energy");
  assert.ok(command, "node.set_energy command registered");
  assert.equal(command.capability, "energy");
  assert.equal(command.mutation, true);
  assert.equal(
    Commands.commandStatus(command, {
      capabilities: { energy: false },
      hasTarget: true,
      connected: true,
    }).enabled,
    false
  );
  assert.equal(
    Commands.commandStatus(command, {
      capabilities: { energy: true },
      hasTarget: true,
      connected: true,
    }).enabled,
    true
  );
});


test("scheduled and deadline commands use independent capabilities", () => {
  const Commands = require("./commands.js");
  const registry = Commands.createRegistry();
  for (const [id, capability] of [
    ["node.schedule", "scheduled"],
    ["node.set_deadline", "deadline"],
  ]) {
    const command = registry.get(id);
    assert.ok(command, id);
    assert.equal(command.capability, capability);
    assert.equal(
      Commands.commandStatus(command, {
        capabilities: { [capability]: false },
        hasTarget: true,
        connected: true,
      }).enabled,
      false
    );
    assert.equal(
      Commands.commandStatus(command, {
        capabilities: { [capability]: true },
        hasTarget: true,
        connected: true,
      }).enabled,
      true
    );
  }
});
