export const POOL_SIZE = 3;

const create = () => new Worker(new URL("@pierre/diffs/worker/worker.js", import.meta.url), { type: "module" });
const warm = [];

export function warmWorkers() {
  try {
    while (warm.length < POOL_SIZE) warm.push(create());
  } catch {}
}

export const takeWorker = () => warm.pop() ?? create();
