export const MOODS = ["idle", "working", "waiting", "sleeping", "happy"];

export function baseMoodFromStatuses(statuses) {
  if (statuses.includes("waiting")) return "waiting";
  if (statuses.includes("working")) return "working";
  return "idle";
}

export function resolveMood({ base, now, lastActivityAt, sleepAfterMs, celebrateUntil = 0 }) {
  if (base === "idle" && celebrateUntil > now) return "happy";
  if (base === "idle" && now - lastActivityAt >= sleepAfterMs) return "sleeping";
  return base;
}