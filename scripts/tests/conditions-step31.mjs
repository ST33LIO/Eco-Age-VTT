import {attackConditionModifier, conditionIsActive} from "../conditions.mjs";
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
const t = (label, expiresAt) => [{label, expiresAt}];
assert.equal(attackConditionModifier("Choked", [], 1), -2);
assert.equal(attackConditionModifier("Choked (2 rounds)", [], 1), -2);
assert.equal(attackConditionModifier("Tagged", [], 1), 0);
assert.equal(attackConditionModifier("", t("Choked", 3), 2), -2);
assert.equal(attackConditionModifier("", t("Choked", 3), 3), 0);
assert.equal(attackConditionModifier("", t("Stunned", 4), 3), 0);
assert.equal(conditionIsActive("CHOKED (duration per GM)", [], "choked"), true);
assert.equal(conditionIsActive("Not Choked", [], "choked"), false);
console.log(`Step 31: ${passed} condition helper assertions passed`);
