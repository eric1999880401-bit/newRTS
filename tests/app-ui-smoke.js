"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ui = require("../app-ui.js");
const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
const main = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)].at(-1)[1];
new vm.Script(main);

// Progress counts the selected main lift's prescribed categories, not warm-ups or other sessions.
const context = { date: "2026-09-09", week: 1, day: 1, family: "Squat", topSets: 1, backoffSets: 3 };
const log = (setType, overrides = {}) => ({ ...context, lift: "Comp Squat", setType, ...overrides });
const work = [log("Top"), log("Back off")];
const noise = [log("Warm up"), log("Secondary"), log("Top", { lift: "Bench" }), log("Top", { date: "2026-09-08" }), log("Back off", { week: 2 }), log("Back off", { day: 2 })];
assert.deepEqual(ui.mainLiftProgress([...work, ...noise], context), { planned: 4, done: 2, percent: 50 });
assert.equal(ui.mainLiftProgress(Array.from({ length: 8 }, () => log("Top")), context).percent, 25);
assert.equal(ui.mainLiftProgress([...work, log("Back off"), log("Back off")], context).percent, 100);
assert.deepEqual(ui.mainLiftProgress(noise, { ...context, topSets: 0, backoffSets: 0 }), { planned: 0, done: 0, percent: 0 });
assert.equal(ui.trainingLabel("Back off", "zh"), "退階");
assert.equal(ui.trainingLabel("Back off", "en"), "Back off");
assert.equal(ui.trainingLabel("My custom lift", "zh"), "My custom lift");

// Exercise the actual application date function at the Taiwan midnight boundary.
const dateCode = main.slice(main.indexOf("function todayString("), main.indexOf("function parseDateValue("));
const dateApi = new Function(`${dateCode}; return todayString;`)();
process.env.TZ = "Asia/Taipei";
assert.equal(dateApi(new Date("2026-09-08T16:30:00Z")), "2026-09-09");
assert.equal(dateApi(new Date("2026-12-31T16:01:00Z")), "2027-01-01");

// Exercise the actual record-center renderer with synthetic old and archived rows.
const historyCode = main.slice(main.indexOf("function openHistoryCenterModal()"), main.indexOf("function collectBuilderInputs()"));
function checkHistory(lang) {
  const rows = Array.from({ length: 150 }, (_, i) => ({
    id: `fixture-${i}`, date: "2020-01-01", order: i, lift: "Squat", setType: "Top",
    reps: 1, weight: 100, rpe: 8, e1rm: 110, archived: i >= 100
  }));
  const ids = ["recordScopeFilter", "recordLiftFilter", "recordDaysFilter", "recordSearchFilter", "recordResultCount", "recordLoadMore", "recordCenterList", "sheetArchiveCycleBtn", "sheetDeleteLogsBtn"];
  const elements = Object.fromEntries(ids.map((id) => [id, {
    value: id === "recordSearchFilter" ? "" : "all", handlers: {},
    addEventListener(event, callback) { this.handlers[event] = callback; }, querySelectorAll() { return []; }
  }]));
  const sandbox = {
    currentLanguage: () => lang, getActiveUser: () => ({ logs: rows.slice(0, 100), archivedCycles: [{}] }),
    getAllTrainingLogs: (_, { includeArchived = true } = {}) => rows.filter((row) => includeArchived || !row.archived),
    buildTrainingOptions: () => "", escapeHtml: String, formatNumber: String, liftFamily: (value) => value,
    parseDateValue: (value) => new Date(value), window: { AppUI: ui },
    openInteractionModal(title, content, mount) {
      assert.equal(title, lang === "zh" ? "紀錄中心" : "Training records");
      assert.match(content, /id="recordScopeFilter"[^>]*><option value="all">/);
      assert.match(content, /id="recordDaysFilter"[^>]*><option value="all">/);
      mount({ querySelector: (selector) => elements[selector.slice(1)] });
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(`${historyCode}; openHistoryCenterModal();`, sandbox);
  assert.equal((elements.recordCenterList.innerHTML.match(/class="record-center-item"/g) || []).length, 80);
  assert.equal(elements.recordLoadMore.hidden, false);
  elements.recordLoadMore.handlers.click();
  assert.equal((elements.recordCenterList.innerHTML.match(/class="record-center-item"/g) || []).length, 150);
  assert.equal(elements.recordLoadMore.hidden, true);
  elements.recordScopeFilter.value = "archived";
  elements.recordScopeFilter.handlers.input();
  assert.equal((elements.recordCenterList.innerHTML.match(/class="record-center-item"/g) || []).length, 50);
  assert.match(elements.recordCenterList.innerHTML, / disabled/);
  elements.recordScopeFilter.value = "active";
  elements.recordScopeFilter.handlers.input();
  assert.equal((elements.recordCenterList.innerHTML.match(/class="record-center-item"/g) || []).length, 80);
  assert.doesNotMatch(elements.recordCenterList.innerHTML, / disabled/);
  elements.recordSearchFilter.value = "nonexistent";
  elements.recordSearchFilter.handlers.input();
  assert.equal(elements.recordLoadMore.hidden, true);
  assert.equal(rows.length, 150);
}
checkHistory("zh");
checkHistory("en");

// Theme state follows the device until the user explicitly toggles it.
const themeCode = main.slice(main.indexOf("let themePinned = false;"), main.indexOf("window.newRtsEngine ="));
const themeAttributes = { "data-theme": "dark" };
const buttonAttributes = {};
const themeIcon = {};
const themeLabel = {};
const meta = {};
let language = "zh";
let deviceChange;
let themeClick;
const themeButton = {
  querySelector: (selector) => selector === ".theme-toggle-icon" ? themeIcon : themeLabel,
  setAttribute: (name, value) => { buttonAttributes[name] = value; },
  addEventListener: (_, callback) => { themeClick = callback; }
};
const themeContext = {
  currentLanguage: () => language,
  document: {
    documentElement: { setAttribute: (name, value) => { themeAttributes[name] = value; }, getAttribute: (name) => themeAttributes[name] },
    getElementById: () => themeButton,
    querySelector: () => ({ setAttribute: (name, value) => { meta[name] = value; } })
  },
  window: { matchMedia: () => ({ addEventListener: (_, callback) => { deviceChange = callback; } }) }
};
vm.createContext(themeContext);
vm.runInContext(themeCode, themeContext);
assert.equal(buttonAttributes["aria-pressed"], "true");
assert.equal(buttonAttributes["aria-label"], "深色模式");
assert.equal(themeLabel.textContent, "深色");
assert.equal(meta.content, "#121618");
deviceChange({ matches: false });
assert.equal(themeAttributes["data-theme"], "light");
themeClick();
deviceChange({ matches: false });
assert.equal(themeAttributes["data-theme"], "dark");
language = "en";
themeContext.applyTheme("dark");
assert.equal(buttonAttributes["aria-label"], "Dark mode");
assert.equal(themeLabel.textContent, "Dark");
assert.equal(themeButton.title, "Turn off dark mode");
themeClick();
assert.equal(buttonAttributes["aria-pressed"], "false");
assert.equal(meta.content, "#f5f7f8");

// Run the real save handler with a deferred store; no network or production writes.
const saveCode = main.slice(main.indexOf("async function saveSet()"), main.indexOf("function deleteLog("));
function createHarness(save) {
  const values = { logDate: "2026-09-09", logWeek: "1", logDay: "1", logLift: "Squat", logSetType: "Top", logWeight: "100", logReps: "5", logRpe: "8", logSessionFocus: "Test", logTechNotes: "", logGeneralNotes: "" };
  const elements = Object.fromEntries(Object.entries(values).map(([id, value]) => [id, { value }]));
  for (const id of ["saveSetBtn", "sheetSaveSetBtn"]) elements[id] = { disabled: false, setAttribute() {}, removeAttribute() {} };
  const user = { logs: [] };
  const advanced = [];
  const sandbox = {
    document: { getElementById: (id) => elements[id] }, crypto: require("node:crypto").webcrypto,
    canWriteFirebase: () => true, getActiveUser: () => user, currentLanguage: () => "zh", getVariationValue: () => "Competition",
    computeCurrentMetrics: () => ({ pct: .8, e1rm: 125, targetReps: 5, targetRpe: 6, suggestedWeight: 95, fatiguePct: null }),
    getSetSavedMessage: () => "saved", advanceLogFormAfterSave(setType) { advanced.push(setType); },
    saveState: save, showToast() {}, refreshAll() {}, renderUserTabs() {}, renderMetrics() {}, renderSessionLog() {}, renderHistory() {}, renderTodayCommandCenter() {}, console: { error() {} }
  };
  vm.createContext(sandbox);
  vm.runInContext(`let setSaveInFlight = false; ${saveCode}; this.runSave = saveSet; this.renumberSessionOrder = renumberSessionOrder; this.recomputeSessionFatigue = recomputeSessionFatigue;`, sandbox);
  return { run: sandbox.runSave, user, elements, advanced, renumberSessionOrder: sandbox.renumberSessionOrder, recomputeSessionFatigue: sandbox.recomputeSessionFatigue };
}
async function mainTest() {
  let release;
  let writes = 0;
  const h = createHarness(() => { writes++; return new Promise((resolve) => { release = resolve; }); });
  const first = h.run();
  assert.equal(h.elements.saveSetBtn.disabled, true);
  assert.equal(await h.run(), false);
  assert.equal(writes, 1);
  assert.equal(h.user.logs.length, 1);
  release(true);
  assert.equal(await first, true);
  assert.equal(h.elements.saveSetBtn.disabled, false);
  // A saved set hands off to the plan-aware form advance exactly once; a failed save never does.
  assert.deepEqual(h.advanced, ["Top"]);
  // New sets take the next number after the day's highest, even when older data left a gap.
  h.user.logs.push({ id: "gap", date: "2026-09-09", order: 7 });
  const second = h.run();
  release(true);
  assert.equal(await second, true);
  assert.equal(h.user.logs.at(-1).order, 8);
  // Renumbering touches one day only and keeps that day's existing order.
  const days = [
    { id: "a", date: "2026-09-01", order: 1, lift: "Squat", setType: "Top", e1rm: 200 },
    { id: "b", date: "2026-09-01", order: 2, lift: "Squat", setType: "Back off", e1rm: 196 },
    { id: "d", date: "2026-09-02", order: 9, lift: "Squat", setType: "Back off", e1rm: 190 },
    { id: "c", date: "2026-09-02", order: 4, lift: "Squat", setType: "Top", e1rm: 200 }
  ];
  h.renumberSessionOrder(days, "2026-09-02");
  assert.deepEqual(days.map((row) => `${row.id}${row.order}`), ["a1", "b2", "d2", "c1"]);
  // Fatigue drop is measured against the top set logged earlier that day, per lift.
  h.recomputeSessionFatigue({ backoffBase: "latestTop", logs: days }, "2026-09-02");
  assert.equal(Math.round(days[2].fatiguePct * 10) / 10, 5);
  assert.equal(days[2].referenceTopE1RM, 200);
  assert.equal(days[3].fatiguePct, undefined);   // the top set itself is left alone
  assert.equal(days[1].fatiguePct, undefined);   // another day is never touched
  // Re-measuring never erases a stored value. Older versions could number a day's only top set after the
  // sets measured against it, and a top set may have been deleted since.
  const legacy = [
    { id: "w", date: "2026-08-01", order: 2, lift: "Squat", setType: "Warm up", e1rm: 120 },
    { id: "b1", date: "2026-08-01", order: 3, lift: "Squat", setType: "Back off", e1rm: 196, referenceTopE1RM: 200, fatiguePct: 2 },
    { id: "b2", date: "2026-08-01", order: 5, lift: "Squat", setType: "Back off", e1rm: 194, referenceTopE1RM: 200, fatiguePct: 3 },
    { id: "t", date: "2026-08-01", order: 9, lift: "Squat", setType: "Top", e1rm: 205 },
    { id: "p", date: "2026-08-01", order: 4, lift: "Deadlift", setType: "Secondary", e1rm: 180, referenceTopE1RM: 230, fatiguePct: 21.7 },
    { id: "g1", date: "2026-08-02", order: 1, lift: "Bench", setType: "Back off", e1rm: 98, referenceTopE1RM: 100, fatiguePct: 2 }
  ];
  h.recomputeSessionFatigue({ backoffBase: "latestTop", logs: legacy }, "2026-08-01");
  // the day's only squat top is still the reference for sets that had one, although it is numbered last
  assert.equal(legacy[1].referenceTopE1RM, 205);
  assert.equal(Math.round(legacy[1].fatiguePct * 100) / 100, 4.39);
  assert.equal(legacy[2].referenceTopE1RM, 205);
  // a warm-up logged before the top never had a reference and does not gain one
  assert.equal(legacy[0].referenceTopE1RM, undefined);
  assert.equal(legacy[0].fatiguePct, undefined);
  // no deadlift top that day: the stored values stay exactly as they were
  assert.deepEqual([legacy[4].referenceTopE1RM, legacy[4].fatiguePct], [230, 21.7]);
  // a day whose top set is gone keeps what it had
  h.recomputeSessionFatigue({ backoffBase: "latestTop", logs: legacy }, "2026-08-02");
  assert.deepEqual([legacy[5].referenceTopE1RM, legacy[5].fatiguePct], [100, 2]);
  // The set that was just edited. Turned into a top set, it becomes its own reference.
  legacy[5].setType = "Top";
  h.recomputeSessionFatigue({ backoffBase: "latestTop", logs: legacy }, "2026-08-02", { resetIds: ["g1"] });
  assert.deepEqual([legacy[5].referenceTopE1RM, legacy[5].fatiguePct], [null, null]);
  // Edited on a day with no top set of that lift, it keeps measuring against the reference it was saved with.
  legacy[4].e1rm = 184;
  h.recomputeSessionFatigue({ backoffBase: "latestTop", logs: legacy }, "2026-08-01", { resetIds: ["p"] });
  assert.deepEqual([legacy[4].referenceTopE1RM, Math.round(legacy[4].fatiguePct * 10) / 10], [230, 20]);
  // Moved to another day (or lift), the old reference no longer applies; a top set there takes over if there is one.
  legacy[4].date = "2026-08-03";
  h.recomputeSessionFatigue({ backoffBase: "latestTop", logs: legacy }, "2026-08-03", { resetIds: ["p"], detachedIds: ["p"] });
  assert.deepEqual([legacy[4].referenceTopE1RM, legacy[4].fatiguePct], [null, null]);
  legacy.push({ id: "t3", date: "2026-08-03", order: 1, lift: "Deadlift", setType: "Top", e1rm: 225 });
  legacy[4].order = 2;
  h.recomputeSessionFatigue({ backoffBase: "latestTop", logs: legacy }, "2026-08-03", { resetIds: ["p"], detachedIds: ["p"] });
  assert.deepEqual([legacy[4].referenceTopE1RM, Math.round(legacy[4].fatiguePct * 100) / 100], [225, 18.22]);
  // With two top sets, a later set follows the top logged before it; once that top is deleted, the earlier one.
  const twoTops = [
    { id: "t1", date: "2026-08-05", order: 1, lift: "Squat", setType: "Top", e1rm: 200 },
    { id: "t2", date: "2026-08-05", order: 2, lift: "Squat", setType: "Top", e1rm: 210 },
    { id: "b", date: "2026-08-05", order: 3, lift: "Squat", setType: "Back off", e1rm: 189, referenceTopE1RM: 210, fatiguePct: 10 }
  ];
  h.recomputeSessionFatigue({ backoffBase: "latestTop", logs: twoTops }, "2026-08-05");
  assert.equal(twoTops[2].referenceTopE1RM, 210);
  twoTops.splice(1, 1);
  h.recomputeSessionFatigue({ backoffBase: "latestTop", logs: twoTops }, "2026-08-05");
  assert.equal(twoTops[1].referenceTopE1RM, 200);
  assert.equal(Math.round(twoTops[1].fatiguePct * 10) / 10, 5.5);
  // Athletes not using the "latest top" base are left alone entirely.
  const otherBase = [
    { id: "x", date: "2026-08-06", order: 2, lift: "Squat", setType: "Back off", e1rm: 190, referenceTopE1RM: 200, fatiguePct: 5 },
    { id: "y", date: "2026-08-06", order: 1, lift: "Squat", setType: "Top", e1rm: 250 }
  ];
  h.recomputeSessionFatigue({ backoffBase: "bestRecent", logs: otherBase }, "2026-08-06");
  assert.equal(otherBase[0].referenceTopE1RM, 200);
  const failing = createHarness(() => Promise.reject(new Error("offline")));
  failing.user.logs.push({ id: "existing", date: "2026-09-08", weight: 95 });
  const prior = JSON.stringify(failing.user.logs);
  assert.equal(await failing.run(), false);
  assert.equal(JSON.stringify(failing.user.logs), prior);
  assert.equal(failing.elements.saveSetBtn.disabled, false);
  const invalid = createHarness(() => { throw new Error("must not save invalid inputs"); });
  invalid.elements.logWeight.value = "-1";
  assert.equal(await invalid.run(), false);
  assert.equal(invalid.user.logs.length, 0);
  console.log("app UI smoke ok: themes, progress, local dates, labels, history pagination/archives, double-save prevention, rollback, input validation, per-day set order, fatigue recompute that never erases stored values");
}
mainTest().catch((error) => { console.error(error); process.exitCode = 1; });
