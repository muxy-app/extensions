import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { decryptVault, encryptVault, validateEnvelope } from "../src/lib/crypto.js";

describe("encrypted vault", () => {
  it("round trips the complete vault without plaintext leakage", async () => {
    const vault = { clients: [{ name: "Acme", projects: [{ name: "Prod", connections: [{ password: "highly-secret", identityFile: "/keys/id" }] }] }] };
    const envelope = await encryptVault(vault, "correct horse battery staple", { iterations: 100_000 });
    assert.equal(validateEnvelope(envelope), true); assert.ok(!JSON.stringify(envelope).includes("highly-secret"));
    assert.deepEqual(await decryptVault(envelope, "correct horse battery staple"), vault);
  });
  it("rejects a wrong password and tampering", async () => {
    const envelope = await encryptVault({ clients: [] }, "right password", { iterations: 100_000 });
    await assert.rejects(decryptVault(envelope, "wrong password"), /Incorrect master password/);
    envelope.ciphertext = `${envelope.ciphertext.slice(0, -4)}AAAA`;
    await assert.rejects(decryptVault(envelope, "right password"), /damaged vault/);
  });
});
