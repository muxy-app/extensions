export function splitFiles(stdout, marker, count) {
  const parts = String(stdout ?? "").split(marker);
  return Array.from({ length: count }, (_, index) => {
    const status = parts[index + 1]?.[0];
    if (status === undefined) return { state: "missing", content: "" };
    return { state: status === "0" ? "ok" : "failed", content: index ? parts[index].slice(1) : parts[0] };
  });
}

export function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await fn(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
