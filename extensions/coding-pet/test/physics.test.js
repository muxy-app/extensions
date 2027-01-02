import assert from "node:assert/strict";
import test from "node:test";
import { SIZE, STRIP, baseOf, frameFor } from "../src/shared/layout.js";
import { kick, step, throwVelocity } from "../src/shared/physics.js";

const max = { x: 800, y: 600 };

test("a thrown pet stays inside and comes to rest on the floor", () => {
  let body = { x: 400, y: 100, vx: 2000, vy: -1500 };
  for (let i = 0; i < 2000 && !body.resting; i += 1) {
    body = step(body, 0.016, max);
    assert.ok(body.x >= 0 && body.x <= max.x && body.y >= 0 && body.y <= max.y);
  }
  assert.equal(body.resting, true);
  assert.equal(body.y, max.y);
});

test("a click sends it back up and drags give a velocity", () => {
  assert.ok(kick({ x: 0, y: 600, vx: 0, vy: 0 }, 1).vy < 0);
  assert.deepEqual(throwVelocity([{ t: 0, x: 0, y: 0 }, { t: 100, x: 50, y: -20 }], 100), { vx: 500, vy: -200 });
  assert.deepEqual(throwVelocity([{ t: 0, x: 0, y: 0 }], 500), { vx: 0, vy: 0 });
});

test("the pet box survives labels and tucking", () => {
  const bounds = { width: 1000, height: 700 };
  const base = { x: 1000 - SIZE, y: 300 };
  for (const options of [{}, { label: true }, { side: "right" }]) {
    assert.deepEqual(baseOf(frameFor(base, bounds, options), bounds), base);
  }
  assert.equal(frameFor(base, bounds, { side: "right" }).width, STRIP);
});
