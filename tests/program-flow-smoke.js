// Imported programs built on a top single plus RPE-capped repeat back-offs:
// header mapping, stop-rule parsing, the "next planned set" walk, resume, notes vs
// accessories, and a lossless backup round trip. Runs the real functions from index.html.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.resolve(__dirname, "..", "index.html"), "utf8");
const mainScript = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)].at(-1)[1];
const coreScript = mainScript.slice(0, mainScript.indexOf("Page navigation") - 10);
const slice = (from, to) => mainScript.slice(mainScript.indexOf(from), mainScript.indexOf(to));

const formValues = { targetRpe: "6.0", targetReps: "5", logSetType: "Top" };
const fakeDocument = {
  getElementById(id) {
    return {
      get value() { return formValues[id] ?? ""; },
      set value(next) { formValues[id] = String(next); }
    };
  }
};

const api = new Function("document", "firebase", "XLSX", "window", `${coreScript}
function getAppliedCoachDecisionForDay() { return null; }
function getScheduleDisplayRow(row) { return row; }
${slice("function parseAccessoryItems(", "function renderAccessoryVisuals(")}
${slice("function programRowToSheetRow(", "function exportAllToExcel(")}
return {
  buildPlannedSet, calcE1RM, computeCurrentMetrics, countsTowardLiftE1rm, createUserProfile, describePlannedSet,
  getBestE1RMByLift, getNextPlannedSet, getPercent1RM, getPlanCueText, getPlanProgress, getResumeTrainingDay,
  getStructuredPrescription, normalizeProgramRow, parseAccessoryItems, parseBackoffRpeCap, programRowToSheetRow,
  roundToIncrement, state, todayString, variationForPlanLift
};
`)(fakeDocument, {}, {}, {});

// ── Import: the sheet's English header row maps to plan fields; its Chinese label row is skipped. ──
const sheetRow = (overrides = {}) => ({
  Week: 1, Day: 1, Phase: "回訓", Focus: "深蹲與相撲起拉", "Main Lift": "Competition Squat",
  "Top Set Target": "1 × 1 @7", "Back-off Plan": "2–3 × 4，首組 @6，達 @7 即停",
  "Secondary Lift": "Paused Sumo Deadlift", "Secondary Prescription": "2 × 2 @6",
  "Accessories / Notes": "槓片離地 2–3 公分停 1 秒再拉完。腳掌三點踩穩。",
  "Top Reps": 1, "Top RPE": 7, "Backoff Sets Min": 2, "Backoff Sets Max": 3, "Backoff Reps": 4, "Backoff RPE": 6,
  ...overrides
});
const labelRow = { Week: "週", Day: "日", Phase: "階段", "Main Lift": "主項", "Top Set Target": "頂組" };
assert.equal(api.normalizeProgramRow(labelRow), null);
const row = api.normalizeProgramRow(sheetRow());
assert.equal(row.mainLift, "Competition Squat");
assert.equal(row.backoffSetsMin, 2);
assert.equal(row.backoffSetsMax, 3);
assert.equal(row.backoffRpe, "6");
assert.equal(row.backoffRpeCap, "");
assert.equal("topSets" in row, false, "a blank Top Sets column must not read as zero top sets");
assert.equal(api.normalizeProgramRow(sheetRow({ "Backoff RPE Cap": 7.5 })).backoffRpeCap, "7.5");
assert.equal(api.normalizeProgramRow(sheetRow({ "Backoff RPE Cap": 70 })).backoffRpeCap, "");
const chineseHeaders = api.normalizeProgramRow({
  週: 2, 日: 3, 階段: "累積", 訓練重點: "硬舉", 主項: "Competition Sumo Deadlift", 頂組: "1 × 1 @7.5", 回降處方: "1–2 × 3，首組 @6.5，達 @7.5 即停",
  副項: "Ascending Pause Bench Press", 副項處方: "3 × 4 @6.5", 當日提示: "先觸胸。", 頂組次數: 1, "頂組 RPE": 7.5,
  回降最低組數: 1, 回降最多組數: 2, 回降次數: 3, "回降起始 RPE": 6.5
});
assert.deepEqual(
  [chineseHeaders.week, chineseHeaders.day, chineseHeaders.mainLift, chineseHeaders.backoffSetsMax, chineseHeaders.backoffRpe, chineseHeaders.accessoriesNotes],
  [2, 3, "Competition Sumo Deadlift", 2, "6.5", "先觸胸。"]
);

// ── Stop rule: an RPE cap comes from the column or from the plan text; fatigue percentages are not caps. ──
const user = api.createUserProfile("qa", "QA");
assert.equal(api.getStructuredPrescription(row, user).backoffRpeCap, 7);
assert.equal(api.getStructuredPrescription({ ...row, backoffRpeCap: "7.5" }, user).backoffRpeCap, 7.5);
assert.equal(api.parseBackoffRpeCap("1–2 × 2，首組 @6，達 @6.5 即停"), 6.5);
assert.equal(api.parseBackoffRpeCap("−5% then 3×5 @6 (stop if any set >6.5)"), 7);
assert.equal(api.parseBackoffRpeCap("4×4 @6 (all comp pauses; stop if >6.5)"), 7);
assert.equal(api.parseBackoffRpeCap("−6% then 3×4 @6 (cap last set ≤7)"), 7);
assert.equal(api.parseBackoffRpeCap("3x3 @7, stop at @8"), 8);
assert.equal(api.parseBackoffRpeCap("Back-off: 2-3 sets x 5 reps @6-7. Fatigue cap 3.0%."), null);
assert.equal(api.parseBackoffRpeCap("2x5 @6; stop if pain reaches 6/10"), null);
assert.equal(api.parseBackoffRpeCap("無回降"), null);
// Text only, no structured columns: sets, reps, start RPE and cap all still come out right.
const textOnly = api.getStructuredPrescription({ topSetTarget: "1 × 1 @7.5", backoffPlan: "3–4 × 3，首組 @6.5，達 @7.5 即停" }, user);
assert.deepEqual(
  [textOnly.topReps, textOnly.topRpe, textOnly.backoffSetsMin, textOnly.backoffSetsMax, textOnly.backoffReps, textOnly.backoffRpe, textOnly.backoffRpeCap],
  ["1", "7.5", 3, 4, "3", "6.5", 7.5]
);
const testDay = api.getStructuredPrescription(api.normalizeProgramRow(sheetRow({
  "Top Set Target": "1 × 1 @7.5（開把）", "Back-off Plan": "無回降", "Secondary Lift": "", "Secondary Prescription": "",
  "Top RPE": 7.5, "Backoff Sets Min": "", "Backoff Sets Max": "", "Backoff Reps": "", "Backoff RPE": ""
})), user);
assert.equal(testDay.backoffSetsMax, 0);
assert.equal(testDay.backoffRpeCap, null);

// ── Variation names: competition lifts stay "Competition"; positional variations keep their full name. ──
assert.deepEqual(api.variationForPlanLift("Competition Paused Bench"), { variation: "Competition", other: "" });
assert.deepEqual(api.variationForPlanLift("Sumo Deadlift"), { variation: "Competition", other: "" });
assert.deepEqual(api.variationForPlanLift("Paused Bench"), { variation: "Paused", other: "" });
assert.deepEqual(api.variationForPlanLift("Close-Grip Bench"), { variation: "Close Grip", other: "" });
assert.deepEqual(api.variationForPlanLift("Paused Sumo Deadlift"), { variation: "Other", other: "Paused Sumo Deadlift" });
assert.deepEqual(api.variationForPlanLift("Low Pin Squat"), { variation: "Other", other: "Low Pin Squat" });

// ── Walking a session: top single → repeat back-offs until the RPE cap → secondary lift → done. ──
const today = api.todayString();
user.program = [row];
api.state.activeUserId = "qa";
api.state.users.qa = user;
Object.assign(formValues, { logDate: today, logWeek: "1", logDay: "1", logLift: "Squat" });
let order = 0;
const log = (lift, setType, weight, reps, rpe, extra = {}) => {
  user.logs.push({ id: `set-${++order}`, order, date: today, week: 1, day: 1, lift, setType, weight, reps, rpe, variation: "Competition", e1rm: api.calcE1RM(weight, reps, rpe), ...extra });
};

let next = api.getNextPlannedSet(user);
assert.deepEqual([next.kind, next.lift, next.setType, next.reps, next.rpe, next.variation, next.weight], ["top", "Squat", "Top", 1, 7, "Competition", null]);
assert.equal(api.describePlannedSet(next, "zh"), "頂組 · 1 下 @7");

log("Squat", "Warm up", 140, 3, 5);
assert.equal(api.getNextPlannedSet(user).kind, "top", "warm-ups do not count as the top set");

log("Squat", "Top", 217.5, 1, 7);
next = api.getNextPlannedSet(user);
const expectedBackoff = api.roundToIncrement(api.calcE1RM(217.5, 1, 7) * api.getPercent1RM(4, 6), 2.5);
assert.equal(expectedBackoff, 192.5);
assert.deepEqual([next.kind, next.setType, next.reps, next.rpe, next.cap, next.index, next.total, next.weight, next.optional], ["backoff", "Back off", 4, 6, 7, 1, 3, 192.5, false]);
assert.equal(api.describePlannedSet(next, "zh"), "退階 1/3 · 192.5 kg × 4 @6");

log("Squat", "Back off", 190, 4, 6);
next = api.getNextPlannedSet(user);
assert.deepEqual([next.index, next.weight, next.weightSource, next.optional], [2, 190, "repeat", false]);

log("Squat", "Back off", 190, 4, 6.5);
next = api.getNextPlannedSet(user);
assert.deepEqual([next.kind, next.index, next.optional], ["backoff", 3, true], "after the minimum sets the next back-off is optional");
assert.equal(api.getPlanProgress(row, user).mainDone, false);

// Branch A: the third set reaches the cap → back-offs are done, the plan moves to the secondary lift.
log("Squat", "Back off", 190, 4, 7);
let progress = api.getPlanProgress(row, user);
assert.deepEqual([progress.capReached, progress.mainDone], [true, true]);
next = api.getNextPlannedSet(user);
assert.deepEqual(
  [next.kind, next.lift, next.setType, next.reps, next.rpe, next.variation, next.other, next.index, next.total, next.weight],
  ["secondary", "Deadlift", "Secondary", 2, 6, "Other", "Paused Sumo Deadlift", 1, 2, null]
);
log("Deadlift", "Secondary", 150, 2, 6, { variation: "Paused Sumo Deadlift" });
next = api.getNextPlannedSet(user);
assert.deepEqual([next.kind, next.index, next.weight, next.weightSource], ["secondary", 2, 150, "repeat"]);
log("Deadlift", "Secondary", 150, 2, 6, { variation: "Paused Sumo Deadlift" });
assert.equal(api.getNextPlannedSet(user), null, "everything planned is logged");

// Branch B: stopping at the minimum and moving on to the secondary lift also finishes the main lift.
user.logs = user.logs.filter((item) => !(item.setType === "Back off" && item.rpe === 7));
progress = api.getPlanProgress(row, user);
assert.deepEqual([progress.capReached, progress.backoffs.length, progress.mainDone], [false, 2, true]);

// A cap hit on the very first back-off ends the back-offs even below the minimum set count.
user.logs = user.logs.filter((item) => item.setType === "Top" || item.setType === "Warm up");
log("Squat", "Back off", 195, 4, 7);
assert.equal(api.getNextPlannedSet(user).kind, "secondary");

// ── Secondary variation work never feeds the competition e1RM or the back-off suggestion. ──
assert.equal(api.countsTowardLiftE1rm({ setType: "Secondary" }), false);
assert.equal(api.countsTowardLiftE1rm({ setType: "Back off" }), true);
log("Deadlift", "Secondary", 150, 2, 6, { variation: "Paused Sumo Deadlift" });
assert.equal(api.getBestE1RMByLift(user, 90).Deadlift, null);
Object.assign(formValues, { logLift: "Deadlift", logSetType: "Secondary", logReps: "2", logRpe: "6", logWeight: "150" });
const secondaryMetrics = api.computeCurrentMetrics();
assert.deepEqual([secondaryMetrics.suggestedWeight, secondaryMetrics.isVariationWork, secondaryMetrics.backoffRpeCap], [null, true, null]);
Object.assign(formValues, { logLift: "Squat", logSetType: "Back off", logReps: "4", logRpe: "7", logWeight: "190" });
const capMetrics = api.computeCurrentMetrics();
assert.deepEqual([capMetrics.backoffRpeCap, capMetrics.rpeCapReached], [7, true]);
Object.assign(formValues, { logRpe: "6.5" });
assert.equal(api.computeCurrentMetrics().rpeCapReached, false);

// ── Next week's top single starts from the last competition single, not from variation work. ──
const lastWeek = new Date();
lastWeek.setDate(lastWeek.getDate() - 7);
const lastWeekDate = api.todayString(lastWeek);
const weekTwo = api.normalizeProgramRow(sheetRow({ Week: 2, "Top Set Target": "1 × 1 @7.5", "Top RPE": 7.5 }));
user.program = [row, weekTwo];
user.logs = [
  { id: "w1-top", order: 1, date: lastWeekDate, week: 1, day: 1, lift: "Squat", variation: "Competition", setType: "Top", weight: 217.5, reps: 1, rpe: 7, e1rm: api.calcE1RM(217.5, 1, 7) },
  { id: "w1-pause", order: 2, date: lastWeekDate, week: 1, day: 1, lift: "Squat", variation: "2-count Pause Squat", setType: "Secondary", weight: 260, reps: 1, rpe: 10, e1rm: 260 },
  // A different variation logged as a top set must not set the competition load either.
  { id: "w1-pin", order: 3, date: lastWeekDate, week: 1, day: 1, lift: "Squat", variation: "Pin", setType: "Top", weight: 250, reps: 1, rpe: 10, e1rm: 250 }
];
Object.assign(formValues, { logWeek: "2", logDay: "1", logLift: "Squat", logSetType: "Top" });
next = api.getNextPlannedSet(user);
assert.deepEqual([next.kind, next.rpe, next.weight, next.weightSource], ["top", 7.5, api.roundToIncrement(api.calcE1RM(217.5, 1, 7) * api.getPercent1RM(1, 7.5), 2.5), "history"]);
assert.equal(next.weight, 220);

// ── A day whose plan says "no back-off" gets no back-off suggestion; unreadable free text still does. ──
user.program = [
  api.normalizeProgramRow(sheetRow({ Week: 12, "Top Set Target": "1 × 1 @7.5（開把）", "Back-off Plan": "無回降", "Secondary Lift": "", "Secondary Prescription": "", "Top RPE": 7.5, "Backoff Sets Min": "", "Backoff Sets Max": "", "Backoff Reps": "", "Backoff RPE": "" })),
  { week: 11, day: 1, mainLift: "Competition Squat", topSetTarget: "1x1 @7", backoffPlan: "repeat sets by feel" }
];
user.logs = [];
Object.assign(formValues, { logWeek: "12", logDay: "1", logLift: "Squat", logSetType: "Top", logReps: "1", logRpe: "7.5", logWeight: "220", targetReps: "4", targetRpe: "6.0" });
const testDayMetrics = api.computeCurrentMetrics();
assert.deepEqual([testDayMetrics.noPlannedBackoff, testDayMetrics.suggestedWeight], [true, null]);
Object.assign(formValues, { logWeek: "11" });
const freeTextMetrics = api.computeCurrentMetrics();
assert.equal(freeTextMetrics.noPlannedBackoff, false);
assert.equal(freeTextMetrics.suggestedWeight, api.roundToIncrement(api.calcE1RM(220, 1, 7.5) * api.getPercent1RM(4, 6), 2.5));

// ── Resume: open on the session that comes next. ──
const plan = [1, 2, 3].flatMap((week) => [1, 2, 3].map((day) => ({ week, day })));
const athlete = (logs, programStartedAt = "") => ({ program: plan, logs, programStartedAt });
assert.deepEqual(api.getResumeTrainingDay(athlete([]), "2026-12-09"), { week: 1, day: 1 });
assert.deepEqual(api.getResumeTrainingDay(athlete([{ date: "2026-12-09", week: 1, day: 2 }]), "2026-12-09"), { week: 1, day: 2 }, "same day: keep going");
assert.deepEqual(api.getResumeTrainingDay(athlete([{ date: "2026-12-07", week: 1, day: 3 }]), "2026-12-09"), { week: 2, day: 1 });
assert.deepEqual(api.getResumeTrainingDay(athlete([{ date: "2026-12-07", week: 3, day: 3 }]), "2026-12-09"), { week: 3, day: 3 }, "end of program stays on the last session");
assert.deepEqual(api.getResumeTrainingDay(athlete([{ date: "2026-11-30", week: 3, day: 3 }], "2026-12-08"), "2026-12-09"), { week: 1, day: 1 }, "sets from before this program was loaded are ignored");
assert.equal(api.getResumeTrainingDay({ program: [], logs: [] }, "2026-12-09"), null);

// ── Notes vs accessories: a coaching sentence that mentions "2 × 2 @6" is a note, not an exercise. ──
const cue = "槓片放穩墊高 2.5–5 公分。若週五仍起槓前移或下背先撐不住，改做地面拉至膝下 2 × 2 @6。";
assert.equal(api.parseAccessoryItems(cue).some((item) => item.sets), false);
assert.equal(api.getPlanCueText({ accessoriesNotes: cue }), cue);
const accessories = api.parseAccessoryItems("RDL 2–3×6–8 @6–7; row 3×8–12; abs 2–3×8–12");
assert.deepEqual(accessories.map((item) => [item.name, item.sets, item.reps]), [["RDL", "2-3", "6-8"], ["row", "3", "8-12"], ["abs", "2-3", "8-12"]]);
assert.equal(api.getPlanCueText({ accessoriesNotes: "RDL 2–3×6–8 @6–7; row 3×8–12" }), "");

// ── Backup → restore keeps every structured field (it used to drop them and fall back to "@6"). ──
const stored = { ...api.normalizeProgramRow(sheetRow({ Week: 2, "Backoff RPE": 6.5, "Backoff RPE Cap": 7.5, "Top RPE": 7.5 })), fatigueTargetPct: 3, prescriptionSummaryZh: "頂組後回降" };
const restored = api.normalizeProgramRow(api.programRowToSheetRow(stored));
for (const key of ["week", "day", "phase", "focus", "mainLift", "topSetTarget", "backoffPlan", "secondaryLift", "secondaryPrescription", "accessoriesNotes",
  "topReps", "topRpe", "backoffSetsMin", "backoffSetsMax", "backoffReps", "backoffRpe", "backoffRpeCap", "fatigueTargetPct", "prescriptionSummaryZh"]) {
  assert.deepEqual(restored[key], stored[key], `backup round trip lost "${key}"`);
}

console.log("program flow smoke ok: header mapping, RPE-cap stop rule, next planned set, variation e1RM isolation, resume, notes vs accessories, lossless backup");
