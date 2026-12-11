import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildSshArgs, buildSshCommand, shellQuote } from "../src/lib/ssh.js";

describe("safe SSH command generation", () => {
  it("quotes shell metacharacters and apostrophes", () => {
    assert.equal(shellQuote("a'b c"), "'a'\"'\"'b c'");
    assert.equal(buildSshCommand({ host: "host; touch /tmp/pwn", port: 22, username: "o'reilly", authMethod: "password" }), "ssh -p 22 'o'\"'\"'reilly@host; touch /tmp/pwn'");
  });
  it("never includes secrets", () => {
    const connection = { host: "prod.test", port: 2222, username: "deploy", authMethod: "identity", identityFile: "/home/me/key file", password: "secret-password", keyPassphrase: "secret-passphrase", proxyJump: { enabled: true, host: "jump.test", port: 22, username: "jump" } };
    const command = buildSshCommand(connection);
    assert.ok(!command.includes("secret-password")); assert.ok(!command.includes("secret-passphrase"));
    assert.ok(command.includes("-i '/home/me/key file'")); assert.ok(command.includes("-J jump@jump.test:22"));
  });
  it("returns structured argv and rejects invalid ports", () => {
    assert.deepEqual(buildSshArgs({ host: "example.com", port: 22, username: "me" }), ["ssh", "-p", "22", "me@example.com"]);
    assert.throws(() => buildSshArgs({ host: "x", port: 70000 }), /Port/);
  });
  it("uses a separate identity file for the jump host when supplied", () => {
    const args = buildSshArgs({ host: "target.example", port: 2222, username: "alice", authMethod: "identity", identityFile: "/keys/target",
      proxyJump: { enabled: true, host: "jump.example", port: 2200, username: "bob", identityFile: "/keys/jump key" } });
    assert.deepEqual(args, ["ssh", "-p", "2222", "-i", "/keys/target", "-o",
      "ProxyCommand=ssh -p 2200 -i '/keys/jump key' -W target.example:2222 bob@jump.example", "alice@target.example"]);
  });
  it("starts an interactive remote shell in the saved directory", () => {
    const args = buildSshArgs({ host: "example.com", username: "me", remoteDirectory: "~/My project's $(name)" });
    assert.deepEqual(args, ["ssh", "-p", "22", "-t", "me@example.com",
      'cd -- "$HOME"/\'My project\'"\'"\'s $(name)\' && exec "${SHELL:-/bin/sh}" -l']);
    const command = buildSshCommand({ host: "example.com", remoteDirectory: "/srv/app; touch /tmp/unsafe" });
    assert.ok(command.includes("cd --"));
    assert.ok(command.includes("'/srv/app; touch /tmp/unsafe'"));
  });
});
