// A save sends only what this browser changed (see "Saving only what changed" in index.html).
// Runs the real functions from index.html:
//   1. unit cases for the patch a save produces;
//   2. the real state -> payload round trip, with fields and records this version does not know about;
//   3. randomized: with nobody else writing, a patch save ends in the same database as the old whole-node save;
//   4. randomized: when another device wrote in the meantime, a patch save keeps what that device wrote.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.resolve(__dirname, "..", "index.html"), "utf8");
const mainScript = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)].at(-1)[1];
const coreScript = mainScript.slice(0, mainScript.indexOf("Page navigation") - 10);
const fakeDocument = { getElementById() { return { value: "" }; } };
const api = new Function("document", "firebase", "XLSX", "window", `${coreScript}
return { toStoredForm, stableStringify, buildScopedPatch, applyScopedPatch, buildScopedDataFromState, hydrateStateFromScopedData };
`)(fakeDocument, {}, {}, {});
const { toStoredForm, stableStringify, buildScopedPatch, applyScopedPatch, buildScopedDataFromState, hydrateStateFromScopedData } = api;

const clone = (value) => JSON.parse(JSON.stringify(value));
const same = (a, b) => stableStringify(toStoredForm(a)) === stableStringify(toStoredForm(b));
const sortedKeys = (patch) => Object.keys(patch).sort();

// Every patch must be a legal multi-location update: no path inside another, only legal key characters, no undefined.
function assertLegalUpdate(patch) {
  const paths = Object.keys(patch);
  paths.forEach((a) => {
    assert.ok(a.length > 0 && a.split("/").every((seg) => seg !== "" && !/[.#$\[\]]/.test(seg)), `illegal path ${a}`);
    paths.forEach((b) => { if (a !== b) assert.ok(!b.startsWith(a + "/"), `${a} is an ancestor of ${b}`); });
    (function check(value) {
      assert.notEqual(value, undefined, `undefined under ${a}`);
      if (value && typeof value === "object") Object.values(value).forEach(check);
    })(patch[a]);
  });
}

// ── 1. Unit cases ──────────────────────────────────────────────────────────────────────────────────────────────
assert.equal(toStoredForm({ a: null, b: [], c: {}, d: [1, null, 2], e: "", f: 0, g: false, h: NaN }).d[2], 2);
assert.deepEqual(toStoredForm({ a: null, b: [], c: {}, e: "", f: 0, g: false, h: NaN }), { e: "", f: 0, g: false });
assert.equal(toStoredForm({ a: { b: { c: null } } }), undefined);
assert.ok(same({ rows: [{ w: 1 }, { w: 2 }] }, { rows: { 1: { w: 2 }, 0: { w: 1 } } }), "a list equals its index-keyed form");

const log = (id, extra = {}) => ({ id, athleteId: "u1", date: "2026-12-01", order: 1, lift: "Squat", weight: 200, reps: 1, rpe: 7, ...extra });
const base = {
  profile: { uid: "U", email: "e@x", activeAthleteId: "u1", uiLanguage: "zh", schemaVersion: 2, updatedAt: "t0" },
  migration: { completed: true, lastSavedAt: "t0", completedAt: "long ago" },
  athletes: { u1: { id: "u1", name: "A", roundingKg: 2.5, personalCalibration: { updatedAt: "t0", sampleCount: 0 }, generatedPlans: [{ id: "p1" }], programStartedAt: "" } },
  programs: { u1: { id: "u1", athleteId: "u1", rows: [{ week: 1, day: 1 }], updatedAt: "t0" } },
  logs: { u1_log_a: log("a"), u1_log_b: log("b", { order: 2 }) }
};
const stamped = (data, stamp) => {
  const out = clone(data);
  out.profile.updatedAt = stamp;
  out.migration.lastSavedAt = stamp;
  Object.values(out.programs).forEach((program) => { program.updatedAt = stamp; });
  Object.values(out.athletes).forEach((athlete) => { if (athlete.personalCalibration) athlete.personalCalibration.updatedAt = stamp; });
  return out;
};

// Nothing changed here: only the two "last saved" stamps go out, no record is touched.
let patch = buildScopedPatch(base, base, stamped(base, "t1"));
assert.deepEqual(sortedKeys(patch), ["migration/lastSavedAt", "profile/updatedAt"]);

// A new set is written whole; nothing else moves.
let next = stamped(base, "t1");
next.logs.u1_log_c = log("c", { order: 3 });
patch = buildScopedPatch(base, base, next);
assert.deepEqual(sortedKeys(patch), ["logs/u1_log_c", "migration/lastSavedAt", "profile/updatedAt"]);
assert.deepEqual(patch["logs/u1_log_c"], log("c", { order: 3 }));

// An edited set is written whole (so it can never exist in pieces); a deleted set is removed; the untouched one is not sent.
next = stamped(base, "t1");
next.logs.u1_log_a.rpe = 8;
delete next.logs.u1_log_b;
patch = buildScopedPatch(base, base, next);
assert.deepEqual(sortedKeys(patch), ["logs/u1_log_a", "logs/u1_log_b", "migration/lastSavedAt", "profile/updatedAt"]);
assert.equal(patch["logs/u1_log_a"].rpe, 8);
assert.equal(patch["logs/u1_log_b"], null);

// Athletes and programs go field by field. Replacing a program sends its rows and stamp, nothing about the athlete's other fields.
next = stamped(base, "t1");
next.programs.u1.rows = [{ week: 1, day: 1 }, { week: 1, day: 2 }];
next.athletes.u1.programStartedAt = "2026-12-09";
patch = buildScopedPatch(base, base, next);
assert.deepEqual(sortedKeys(patch), ["athletes/u1/programStartedAt", "migration/lastSavedAt", "profile/updatedAt", "programs/u1/rows", "programs/u1/updatedAt"]);
assertLegalUpdate(patch);

// A field removed here is removed (an emptied list does not exist in the database).
next = stamped(base, "t1");
next.athletes.u1.generatedPlans = [];
patch = buildScopedPatch(base, base, next);
assert.equal(patch["athletes/u1/generatedPlans"], null);

// Fields and records this browser never knew about are not ours to remove, and survive an edit of the record they sit on.
const withUnknown = clone(base);
withUnknown.profile.addedByNewerVersion = true;
withUnknown.athletes.u1.futureField = { keep: 1 };
withUnknown.logs.u1_log_a.videoRef = "videos/a.mp4";
withUnknown.logs.orphan_log_z = { id: "z", athleteId: "gone", weight: 1 };
withUnknown.somethingElse = { untouched: true };
next = stamped(base, "t1");               // this browser's view simply lacks all of the above
next.logs.u1_log_a.rpe = 8;
next.athletes.u1.name = "A2";
patch = buildScopedPatch(withUnknown, base, next);
assertLegalUpdate(patch);
assert.deepEqual(sortedKeys(patch), ["athletes/u1/name", "logs/u1_log_a", "migration/lastSavedAt", "profile/updatedAt"]);
let after = applyScopedPatch(withUnknown, patch);
assert.equal(after.profile.addedByNewerVersion, true);
assert.deepEqual(after.athletes.u1.futureField, { keep: 1 });
assert.equal(after.logs.u1_log_a.videoRef, "videos/a.mp4");
assert.equal(after.logs.u1_log_a.rpe, 8);
assert.equal(after.logs.orphan_log_z.weight, 1);
assert.deepEqual(after.somethingElse, { untouched: true });
// ...but a field this browser did know about and removed is removed, even from a record with unknown fields.
next.logs.u1_log_a = log("a", { rpe: 8 });
delete next.logs.u1_log_a.lift;
patch = buildScopedPatch(withUnknown, base, next);
after = applyScopedPatch(withUnknown, patch);
assert.equal("lift" in after.logs.u1_log_a, false);
assert.equal(after.logs.u1_log_a.videoRef, "videos/a.mp4");

// What the browser adds while loading (defaults, derived values) is not a change: untouched records are not rewritten
// just because the stored copy looks different from this version's idea of it.
const stored = clone(base);
delete stored.logs.u1_log_a.order;                          // an older record without the field
const normalized = clone(base);                             // this browser fills it in on load
normalized.logs.u1_log_a.order = 1;
next = stamped(normalized, "t1");
next.logs.u1_log_b.rpe = 9;
patch = buildScopedPatch(stored, normalized, next);
assert.deepEqual(sortedKeys(patch), ["logs/u1_log_b", "migration/lastSavedAt", "profile/updatedAt"]);

// A brand-new account: everything is new to the server and is written whole.
patch = buildScopedPatch(null, null, base);
assertLegalUpdate(patch);
assert.ok(same(applyScopedPatch(null, patch), base));
// A record the server lacks is written even if this browser "started with it" (a default it made up).
patch = buildScopedPatch({ profile: base.profile, migration: base.migration }, base, stamped(base, "t1"));
assert.ok(["athletes/u1", "programs/u1", "logs/u1_log_a", "logs/u1_log_b"].every((key) => key in patch));

// A field name that cannot be a path segment falls back to writing that record whole.
next = stamped(base, "t1");
next.athletes.u1["odd/key"] = 1;
patch = buildScopedPatch(base, base, next);
assert.ok("athletes/u1" in patch && !Object.keys(patch).some((key) => key.startsWith("athletes/u1/")));

// applyScopedPatch mirrors what the database does with such an update.
assert.deepEqual(applyScopedPatch({ a: { b: { c: 1, d: 2 } } }, { "a/b/c": null, "a/b/d": null, "x/y": [1, 2] }), { x: { y: { 0: 1, 1: 2 } } });

// ── 2. The real state -> payload round trip ───────────────────────────────────────────────────────────────────
const account = {
  migration: { completed: true, lastSavedAt: "t0" },
  profile: { uid: "U", email: "e@x", activeAthleteId: "u1", uiLanguage: "zh", schemaVersion: 2, updatedAt: "t0", legacyFlag: true },
  athletes: {
    u1: { id: "u1", legacyId: "u1", name: "Erric", roundingKg: 2.5, fatigueDropPct: 5, backoffBase: "latestTop", customLegacyField: "keep-me" },
    u2: { id: "u2", legacyId: "u2", name: "Pig", roundingKg: 2.5, fatigueDropPct: 5, backoffBase: "latestTop" }
  },
  programs: {
    u1: { id: "u1", athleteId: "u1", updatedAt: "t0", rows: [{ week: 1, day: 1, mainLift: "Competition Squat", topSetTarget: "1 × 1 @7", coachNote: "custom column" }] },
    u2: { id: "u2", athleteId: "u2", updatedAt: "t0", rows: [{ week: 1, day: 1, mainLift: "Bench" }] }
  },
  logs: {
    u1_log_a: { id: "a", scopedKey: "u1_log_a", athleteId: "u1", legacyAthleteId: "u1", date: "2026-12-01", week: 1, day: 1, order: 1, lift: "Squat", variation: "Competition", setType: "Top", reps: 1, weight: 215, rpe: 7, videoRef: "v.mp4" },
    u1_log_b: { id: "b", scopedKey: "u1_log_b", athleteId: "u1", legacyAthleteId: "u1", date: "2026-12-01", week: 1, day: 1, order: 2, lift: "Squat", variation: "Competition", setType: "Back off", reps: 4, weight: 190, rpe: 6 },
    u2_log_c: { id: "c", scopedKey: "u2_log_c", athleteId: "u2", legacyAthleteId: "u2", date: "2026-12-01", week: 1, day: 1, order: 1, lift: "Bench", variation: "Competition", setType: "Top", reps: 3, weight: 80, rpe: 8 },
    zz_log_orphan: { id: "orphan", athleteId: "deleted-athlete", date: "2025-01-01", weight: 100 }
  },
  extraTopLevel: { note: "not one of ours" }
};
const session = () => {
  const state = hydrateStateFromScopedData(clone(account));
  return { state, baseline: buildScopedDataFromState(state, "U", "e@x") };
};
const payloadOf = (state) => ({ ...buildScopedDataFromState(state, "U", "e@x"), migration: { ...account.migration, completed: true, lastSavedAt: "t1" } });
// Save stamps come from the clock (the real payload builder stamps each program), so they are left out of these lists.
const recordsTouched = (p) => Object.keys(p).filter((key) => !/^(profile\/updatedAt|migration\/lastSavedAt|programs\/[^/]+\/updatedAt)$/.test(key)).sort();

// Opening and saving without changing anything touches no record at all.
let s = session();
patch = buildScopedPatch(account, s.baseline, payloadOf(s.state));
assertLegalUpdate(patch);
assert.deepEqual(recordsTouched(patch), []);

// Logging one set writes that set and nothing else.
s = session();
s.state.users.u1.logs.push({ id: "new", date: "2026-12-09", week: 1, day: 2, order: 1, lift: "Bench", variation: "Competition", setType: "Top", reps: 1, weight: 95, rpe: 7 });
patch = buildScopedPatch(account, s.baseline, payloadOf(s.state));
assertLegalUpdate(patch);
assert.deepEqual(recordsTouched(patch), ["logs/u1_log_new"]);
after = applyScopedPatch(account, patch);
assert.equal(after.logs.u1_log_new.athleteId, "u1");
assert.equal(after.logs.zz_log_orphan.weight, 100, "a record this browser could not place is left alone");
assert.equal(after.athletes.u1.customLegacyField, "keep-me");
assert.equal(after.profile.legacyFlag, true);
assert.deepEqual(after.extraTopLevel, { note: "not one of ours" });
assert.equal(after.programs.u1.rows[0].coachNote, "custom column");

// Deleting one set removes that set only; editing one writes that one only, and keeps its unknown field.
s = session();
s.state.users.u1.logs = s.state.users.u1.logs.filter((row) => row.id !== "b");
s.state.users.u1.logs.find((row) => row.id === "a").rpe = 7.5;
patch = buildScopedPatch(account, s.baseline, payloadOf(s.state));
assert.deepEqual(recordsTouched(patch), ["logs/u1_log_a", "logs/u1_log_b"]);
after = applyScopedPatch(account, patch);
assert.equal(after.logs.u1_log_b, undefined);
assert.equal(after.logs.u1_log_a.rpe, 7.5);
assert.equal(after.logs.u1_log_a.videoRef, "v.mp4");
assert.ok(after.logs.u2_log_c && after.logs.zz_log_orphan);

// Replacing one athlete's program touches that program and that athlete's start date, not the other athlete.
s = session();
s.state.users.u1.program = [{ week: 1, day: 1, mainLift: "Competition Squat" }, { week: 1, day: 2, mainLift: "Competition Paused Bench" }];
s.state.users.u1.programStartedAt = "2026-12-09";
patch = buildScopedPatch(account, s.baseline, payloadOf(s.state));
assertLegalUpdate(patch);
assert.deepEqual(recordsTouched(patch), ["athletes/u1/programStartedAt", "programs/u1/rows"]);
assert.ok(!Object.keys(patch).some((key) => key.startsWith("programs/u2")), "the other athlete's program is not sent, stamp included");
after = applyScopedPatch(account, patch);
assert.equal(Object.keys(after.programs.u1.rows).length, 2);
assert.ok(same(after.programs.u2, account.programs.u2));

// Removing an athlete removes the athlete, the program and that athlete's sets, and nothing of anyone else's.
s = session();
delete s.state.users.u2;
patch = buildScopedPatch(account, s.baseline, payloadOf(s.state));
assert.deepEqual(recordsTouched(patch), ["athletes/u2", "logs/u2_log_c", "programs/u2"]);
assert.ok(recordsTouched(patch).every((key) => patch[key] === null));

// ── 3 & 4. Randomized checks against independent models ───────────────────────────────────────────────────────
function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const FIELD_SECTIONS = ["profile", "migration"];
const FIELDWISE = ["athletes", "programs"];
const WHOLE = ["logs", "readinessChecks", "coachDecisions", "videoReviews", "videoAnalyses", "aiCoachRequests", "aiCoachSessions"];
const SMALL = ["readinessChecks", "coachDecisions", "videoReviews"];

function randomAccount(rng) {
  const int = (n) => Math.floor(rng() * n);
  const pick = (list) => list[int(list.length)];
  const data = {
    profile: { uid: "U", email: "e@x", activeAthleteId: "a0", uiLanguage: pick(["zh", "en"]), schemaVersion: 2 },
    migration: { completed: true, completedAt: "long ago" },
    athletes: {}, programs: {}, logs: {}
  };
  if (rng() < 0.4) data.profile.note = pick(["x", "y"]);
  for (let a = 0; a < 1 + int(3); a += 1) {
    const id = `a${a}`;
    data.athletes[id] = { id, name: pick(["A", "B", "C"]), roundingKg: pick([2.5, 5]), athleteProfile: { trainingAge: pick(["new", "old"]), days: 3 + int(3) } };
    if (rng() < 0.5) data.athletes[id].generatedPlans = { 0: { id: "g", weeks: 1 + int(12) } };
    if (rng() < 0.3) data.athletes[id].archivedCycles = { 0: { id: "c", logs: { 0: { weight: 100 + int(50) } } } };
    data.programs[id] = { id, athleteId: id, rows: Object.fromEntries(Array.from({ length: 1 + int(3) }, (_, i) => [i, { week: 1, day: i + 1, lift: pick(["S", "B", "D"]) }])) };
    for (let n = 0; n < int(5); n += 1) data.logs[`${id}_log_s${n}`] = { id: `s${n}`, athleteId: id, order: n + 1, weight: 100 + int(100), rpe: 6 + int(4), ...(rng() < 0.3 ? { notes: pick(["ok", "hard"]) } : {}) };
  }
  SMALL.forEach((section) => { if (rng() < 0.3) data[section] = { [`a0_${section}_1`]: { id: "1", athleteId: "a0", value: int(9) } }; });
  return data;
}
// A handful of edits by one actor ("A" = this browser, "B" = another device). Ids carry the actor, so no collisions.
function randomEdits(source, rng, actor) {
  const int = (n) => Math.floor(rng() * n);
  const pick = (list) => list[int(list.length)];
  const data = clone(source);
  const steps = 1 + int(5);
  for (let i = 0; i < steps; i += 1) {
    const athleteIds = Object.keys(data.athletes);
    const logKeys = Object.keys(data.logs || {});
    const op = int(13);
    if (op === 0 && athleteIds.length) { const id = pick(athleteIds); const n = `${actor}${i}${int(1000)}`; (data.logs = data.logs || {})[`${id}_log_${n}`] = { id: n, athleteId: id, order: 9, weight: 50 + int(200), rpe: 7 }; }
    else if (op === 1 && logKeys.length) delete data.logs[pick(logKeys)];
    else if (op === 2 && logKeys.length) data.logs[pick(logKeys)].rpe = 5 + int(11) / 2;
    else if (op === 3 && logKeys.length) data.logs[pick(logKeys)][`extra${actor}`] = int(9);
    else if (op === 4 && logKeys.length) delete data.logs[pick(logKeys)].notes;
    else if (op === 5 && athleteIds.length) data.athletes[pick(athleteIds)].name = `${actor}-${int(99)}`;
    else if (op === 6 && athleteIds.length) delete data.athletes[pick(athleteIds)].generatedPlans;
    else if (op === 7 && athleteIds.length) { const athlete = data.athletes[pick(athleteIds)]; athlete.athleteProfile = { ...(athlete.athleteProfile || {}), days: int(7) }; }
    else if (op === 8 && athleteIds.length) { const id = pick(athleteIds); data.programs[id].rows = { 0: { week: 1, day: 1, lift: `${actor}${int(99)}` } }; data.programs[id].updatedAt = `${actor}${i}`; }
    else if (op === 9) { const id = `n${actor}${i}${int(1000)}`; data.athletes[id] = { id, name: actor, roundingKg: 2.5 }; data.programs[id] = { id, athleteId: id, rows: { 0: { week: 1, day: 1 } } }; }
    else if (op === 10 && athleteIds.length > 1) { const id = pick(athleteIds); delete data.athletes[id]; delete data.programs[id]; Object.keys(data.logs || {}).forEach((key) => { if (data.logs[key].athleteId === id) delete data.logs[key]; }); }
    else if (op === 11) { if (rng() < 0.5) data.profile.uiLanguage = pick(["zh", "en"]); else if (rng() < 0.5) delete data.profile.note; else data.profile.note = `${actor}${int(9)}`; }
    else if (op === 12) { const section = pick(SMALL); const key = `a0_${section}_${actor}${int(3)}`; data[section] = data[section] || {}; if (data[section][key] && rng() < 0.5) delete data[section][key]; else data[section][key] = { id: key, athleteId: "a0", value: int(9) }; }
  }
  return toStoredForm(data) || {};
}
// The old save: every section this browser holds replaces the server's.
const oldSave = (server, payload) => {
  const out = clone(server);
  [...FIELD_SECTIONS, ...FIELDWISE, ...WHOLE].forEach((section) => { if (payload[section] === undefined) delete out[section]; else out[section] = clone(payload[section]); });
  return out;
};
// What should be in the database after this browser (which started from `start` and now holds `mine`) saves,
// when the server meanwhile moved from `start` to `theirs`. Written independently of the implementation.
function expectedMerge(start, theirs, mine) {
  const out = clone(theirs);
  const eq = (a, b) => stableStringify(a) === stableStringify(b);
  const mergeFields = (startRecord, theirRecord, myRecord) => {
    const result = theirRecord ? clone(theirRecord) : {};
    Object.keys(myRecord).forEach((field) => { if (!eq(myRecord[field], startRecord[field])) result[field] = clone(myRecord[field]); });
    Object.keys(startRecord).forEach((field) => { if (!(field in myRecord)) delete result[field]; });
    return result;
  };
  FIELD_SECTIONS.forEach((section) => {
    const merged = mergeFields(start[section] || {}, theirs[section], mine[section] || {});
    if (Object.keys(merged).length) out[section] = merged; else delete out[section];
  });
  [...FIELDWISE, ...WHOLE].forEach((section) => {
    const startSection = start[section] || {}, mySection = mine[section] || {};
    const result = clone(theirs[section] || {});
    Object.keys(mySection).forEach((key) => {
      if (!(key in startSection)) { result[key] = clone(mySection[key]); return; }           // created here
      if (eq(mySection[key], startSection[key])) return;                                     // untouched here: theirs stands
      if (FIELDWISE.includes(section)) {
        const merged = mergeFields(startSection[key], (theirs[section] || {})[key], mySection[key]);
        // only the changed fields are sent, so a record they deleted comes back holding just those
        if ((theirs[section] || {})[key]) result[key] = merged;
        else {
          const onlyChanged = {};
          Object.keys(mySection[key]).forEach((field) => { if (!eq(mySection[key][field], startSection[key][field])) onlyChanged[field] = clone(mySection[key][field]); });
          if (Object.keys(onlyChanged).length) result[key] = onlyChanged; else delete result[key];
        }
      } else {
        result[key] = clone(mySection[key]);                                                 // changed here: sent whole
      }
    });
    Object.keys(startSection).forEach((key) => { if (!(key in mySection)) delete result[key]; }); // deleted here
    if (Object.keys(result).length) out[section] = result; else delete out[section];
  });
  return toStoredForm(out) || {};
}

const rng = mulberry32(20261209);
let alone = 0, together = 0, preserved = 0;
for (let round = 0; round < 4000; round += 1) {
  const start = toStoredForm(randomAccount(rng));
  const mine = randomEdits(start, rng, "A");
  const myPatch = buildScopedPatch(start, start, mine);
  assertLegalUpdate(myPatch);

  // 3. Nobody else wrote: same end state as replacing every section.
  assert.ok(same(applyScopedPatch(start, myPatch), oldSave(start, mine)), `round ${round}: patch save differs from whole-node save`);
  alone += 1;

  // 4. Another device wrote first and this browser never heard about it.
  const theirs = randomEdits(start, rng, "B");
  const merged = applyScopedPatch(theirs, myPatch);
  const expected = expectedMerge(start, theirs, mine);
  assert.ok(same(merged, expected), `round ${round}: merge differs\npatch ${JSON.stringify(myPatch)}\n got ${stableStringify(merged)}\nwant ${stableStringify(expected)}`);
  together += 1;
  // and, stated directly: a set the other device added, or edited without this browser touching it, is still there
  Object.keys(theirs.logs || {}).forEach((key) => {
    const untouchedHere = !(key in (start.logs || {})) || ((mine.logs || {})[key] && same(mine.logs[key], start.logs[key]));
    if (untouchedHere) { assert.ok(same(merged.logs[key], theirs.logs[key]), `round ${round}: lost the other device's ${key}`); preserved += 1; }
  });
}
console.log(`save patch smoke ok: unit cases, real payload round trip, ${alone} solo saves equal to whole-node saves, ${together} two-device merges, ${preserved} of the other device's sets kept`);
