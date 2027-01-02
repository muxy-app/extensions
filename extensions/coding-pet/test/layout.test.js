import assert from "node:assert/strict";
import test from "node:test";
import { choiceFor } from "../src/shared/choice.js";
import { SCALES, baseOf, boxOf, frameFor, pulledOut } from "../src/shared/layout.js";

const bounds = { width: 1000, height: 700 };

test("the pet box survives every size, labelled or tucked", () => {
  for (const { value: scale } of SCALES) {
    const size = boxOf(scale);
    for (const base of [{ x: 300, y: 300 }, { x: bounds.width - size, y: 300 }]) {
      const options = base.x === 300 ? [{}, { label: true }] : [{ side: "right" }];
      for (const option of options) {
        assert.deepEqual(baseOf(frameFor(base, bounds, { ...option, scale }), bounds, size), base);
      }
    }
  }
});

test("a tucked pet stays tucked only near a side edge", () => {
  assert.equal(pulledOut(400, bounds, 140), true);
  assert.equal(pulledOut(860, bounds, 140), false);
  assert.equal(pulledOut(10, bounds, 140), false);
});

test("a project pet overrides the default", () => {
  const boba = { url: "b" };
  assert.equal(choiceFor("p", boba, {}), boba);
  assert.equal(choiceFor("p", boba, { p: null }), null);
  assert.equal(choiceFor(null, null, undefined), null);
});
