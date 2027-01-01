import test from "node:test";
import assert from "node:assert/strict";
import { baseMoodFromStatuses, resolveMood } from "../src/shared/mood.js";

test("waiting outranks working", () => {
  assert.equal(baseMoodFromStatuses(["working", "waiting", "idle"]), "waiting");
});

test("working outranks idle", () => {
  assert.equal(baseMoodFromStatuses(["idle", "working"]), "working");
});

test("no agents means idle", () => {
  assert.equal(baseMoodFromStatuses([]), "idle");
  assert.equal(baseMoodFromStatuses(["idle", "idle"]), "idle");
});

test("a recent notification keeps an idle pet happy", () => {
  const now = 1000;
  const mood = resolveMood({
    base: "idle",
    now,
    lastActivityAt: 0,
    sleepAfterMs: 500,
    celebrateUntil: now + 100,
  });
  assert.equal(mood, "happy");
});

test("celebration ends before the sleep threshold", () => {
  const now = 1000;
  const mood = resolveMood({
    base: "idle",
    now,
    lastActivityAt: 900,
    sleepAfterMs: 500,
    celebrateUntil: now - 1,
  });
  assert.equal(mood, "idle");
});

test("a quiet stretch puts the pet to sleep", () => {
  const now = 10_000;
  const mood = resolveMood({
    base: "idle",
    now,
    lastActivityAt: now - 600,
    sleepAfterMs: 500,
  });
  assert.equal(mood, "sleeping");
});

test("busy agents never sleep", () => {
  const now = 10_000;
  assert.equal(
    resolveMood({ base: "working", now, lastActivityAt: 0, sleepAfterMs: 500 }),
    "working",
  );
  assert.equal(
    resolveMood({ base: "waiting", now, lastActivityAt: 0, sleepAfterMs: 500 }),
    "waiting",
  );
});