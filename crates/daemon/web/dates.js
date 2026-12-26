"use strict";

(function attachExpDates(globalScope) {
  function pad2(value) {
    return String(value).padStart(2, "0");
  }

  function isoFromUtcDate(date) {
    return date.getUTCFullYear() + "-" + pad2(date.getUTCMonth() + 1) + "-" + pad2(date.getUTCDate());
  }

  function parseIsoDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || "").trim());
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      return null;
    }
    return date;
  }

  function addDaysIso(iso, days) {
    const date = parseIsoDate(iso);
    if (!date) return null;
    date.setUTCDate(date.getUTCDate() + days);
    return isoFromUtcDate(date);
  }

  function parseDateQuickValue(input, todayIso) {
    const raw = String(input || "").trim().toLowerCase();
    const base = parseIsoDate(todayIso);
    if (!base) return { ok: false, error: "A valid local today date is required." };
    if (raw === "") return { ok: false, error: "Enter a date, today, tomorrow, +Nd or a weekday." };
    if (raw === "today") return { ok: true, value: isoFromUtcDate(base) };
    if (raw === "tomorrow") return { ok: true, value: addDaysIso(todayIso, 1) };
    const offset = /^\+(\d{1,3})d$/.exec(raw);
    if (offset) return { ok: true, value: addDaysIso(todayIso, Number(offset[1])) };
    const weekdays = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
    const weekdaysLong = {
      sunday: 0,
      monday: 1,
      tuesday: 2,
      wednesday: 3,
      thursday: 4,
      friday: 5,
      saturday: 6,
    };
    const target = weekdays[raw] !== undefined ? weekdays[raw] : weekdaysLong[raw];
    if (target !== undefined) {
      const delta = ((target - base.getUTCDay() + 7) % 7) || 7;
      return { ok: true, value: addDaysIso(todayIso, delta) };
    }
    const date = parseIsoDate(raw);
    if (date) return { ok: true, value: isoFromUtcDate(date) };
    return { ok: false, error: "Enter YYYY-MM-DD, today, tomorrow, +Nd or a weekday." };
  }

  const api = { parseIsoDate, isoFromUtcDate, addDaysIso, parseDateQuickValue };
  if (globalScope) globalScope.ExpDates = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
