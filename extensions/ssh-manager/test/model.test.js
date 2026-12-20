import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { listConnections, normalizeConnection } from "../src/lib/model.js";

describe("connection model", () => {
  it("searches hierarchy, tags and notes and sorts favorites then last-used", () => {
    const a = normalizeConnection({ id: "a", label: "Old", host: "old.test", tags: ["db"], lastUsedAt: "2026-01-01T00:00:00Z" });
    const b = normalizeConnection({ id: "b", label: "Fav", host: "fav.test", favorite: true });
    const c = normalizeConnection({ id: "c", label: "New", host: "new.test", notes: "production", lastUsedAt: "2026-02-01T00:00:00Z" });
    const vault = { clients: [{ name: "Acme", projects: [{ name: "Platform", connections: [a, b, c] }] }] };
    assert.deepEqual(listConnections(vault).map((x) => x.connection.id), ["b", "c", "a"]);
    assert.deepEqual(listConnections(vault, "production").map((x) => x.connection.id), ["c"]);
    assert.equal(listConnections(vault, "Acme").length, 3);
  });
});
