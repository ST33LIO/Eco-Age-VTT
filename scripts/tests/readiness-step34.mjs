import nodeAssert from "node:assert/strict";

// Count each assertion as it passes, so the summary line reports what actually ran.
let passed = 0;
const assert = {
  equal(actual, expected) {
    nodeAssert.equal(actual, expected);
    passed++;
  },
  ok(value) {
    nodeAssert.ok(value);
    passed++;
  },
};
import {characterReadiness} from "../readiness.mjs";
const ok = {race: "Veyrali", career: "Sky Pirate", level: 1, modes: {morph: "", gunstaff: ""}};
const slots = {weapon: 4, skill: 3, flex: 0};
assert.equal(
  characterReadiness(ok, [], {slots}, {weapon: 1, skill: 1, overBudget: false}, 0).complete,
  true,
);
const human = {...ok, race: "Human", humanCore: "", humanSecondary: "", humanSkill: ""};
assert.equal(characterReadiness(human, [], {slots}, {weapon: 0, skill: 0}, 0).warnings.length, 3);
const custom = {...ok, race: "Custom", customRace: ""};
assert.ok(
  characterReadiness(custom, [], {slots}, {weapon: 0, skill: 0}, 0).warnings.some(x =>
    x.includes("custom race"),
  ),
);
const stale = {...ok, armorId: "gone", modes: {morph: "gone"}};
assert.equal(characterReadiness(stale, [], {slots}, {weapon: 0, skill: 0}, 0).warnings.length, 2);
const items = [{id: "w1", name: "Blaster", type: "weapon", system: {ammoItemId: "ammo"}}];
assert.ok(
  characterReadiness(ok, items, {slots}, {weapon: 0, skill: 0, overBudget: true}, 2).warnings
    .length === 3,
);
console.log(`Step 34 readiness: ${passed} checks passed`);
