const GRAVITY = 2600;
const BOUNCE = 0.62;
const FRICTION = 0.85;
const MAX_SPEED = 2600;
const KICK = 1100;
const REST_VX = 30;
const REST_VY = 90;

const limit = (value) => Math.max(-MAX_SPEED, Math.min(MAX_SPEED, value));

// Velocity in px/s from the last moments of a drag, as {t, x, y} samples.
export function throwVelocity(samples, now) {
  const recent = samples.filter((s) => now - s.t <= 120);
  if (recent.length < 2) return { vx: 0, vy: 0 };
  const first = recent[0];
  const last = recent[recent.length - 1];
  const seconds = Math.max(last.t - first.t, 1) / 1000;
  return { vx: limit((last.x - first.x) / seconds), vy: limit((last.y - first.y) / seconds) };
}

// One step of a thrown pet inside [0, max.x] x [0, max.y].
export function step(body, seconds, max) {
  let { x, y, vx, vy } = body;
  vy += GRAVITY * seconds;
  x += vx * seconds;
  y += vy * seconds;
  if (x < 0 || x > max.x) {
    x = x < 0 ? 0 : max.x;
    vx = -vx * BOUNCE;
  }
  if (y < 0) {
    y = 0;
    vy = -vy * BOUNCE;
  }
  let resting = false;
  if (y >= max.y) {
    y = max.y;
    vy = -vy * BOUNCE;
    vx *= FRICTION;
    if (Math.abs(vy) < REST_VY) {
      vy = 0;
      resting = Math.abs(vx) < REST_VX;
    }
  }
  return { x, y, vx, vy, resting };
}

// A click in flight sends it back up, away from where it was hit (-1 to 1).
export function kick(body, offset) {
  return { ...body, vx: limit(body.vx - offset * 500), vy: -KICK };
}
