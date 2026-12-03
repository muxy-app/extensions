import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// `ssh` is simulated: the last argument is the remote command, run by a local sh.
globalThis.muxy = {
  async exec(argv, { stdin } = {}) {
    const cmd = argv[0] === "ssh" ? ["sh", "-c", argv.at(-1)] : argv;
    const r = spawnSync(cmd[0], cmd.slice(1), { input: stdin, encoding: "utf8" });
    return { stdout: r.stdout, stderr: r.stderr, exitCode: r.status ?? 1, timedOut: false, truncated: false };
  },
};

const { fs, set_remote, current_remote, detect_remote, parse_prompt, parse_ssh_command } = await import("@/shared/remote");

const root = mkdtempSync(join(tmpdir(), "files-remote-"));
mkdirSync(join(root, "src"));
writeFileSync(join(root, "a.txt"), "héllo\n");
writeFileSync(join(root, ".hidden"), "x");
writeFileSync(join(root, "src", "b.js"), "1");
set_remote({ dest: "h", opts: [], root, key: "k" });

test("list", async () => {
  const items = await fs.list("");
  const names = items.map((i) => `${i.isDirectory ? "d" : "f"}:${i.name}`).sort();
  assert.deepEqual(names, ["d:src", "f:.hidden", "f:a.txt"]);
  assert.deepEqual((await fs.list("src")).map((i) => i.path), ["src/b.js"]);
});

test("read/write round trip with unicode and quotes", async () => {
  assert.equal((await fs.read("a.txt")).content, "héllo\n");
  await fs.write("it's \"odd\".txt", "ünï ✓\nline 2");
  assert.equal((await fs.read("it's \"odd\".txt")).content, "ünï ✓\nline 2");
  assert.equal(readFileSync(join(root, "it's \"odd\".txt"), "utf8"), "ünï ✓\nline 2");
});

test("stat, mkdir, rename, move, delete", async () => {
  assert.equal((await fs.stat("src")).isDirectory, true);
  await assert.rejects(fs.stat("nope"));
  await fs.mkdir("new dir");
  assert.ok(existsSync(join(root, "new dir")));
  assert.deepEqual(await fs.rename("a.txt", "c.txt"), { path: "c.txt" });
  await assert.rejects(fs.rename("c.txt", "src"), /already exists/);
  assert.deepEqual(await fs.move(["c.txt"], "new dir"), ["new dir/c.txt"]);
  assert.ok(existsSync(join(root, "new dir", "c.txt")));
  await fs.delete(["new dir"]);
  assert.ok(!existsSync(join(root, "new dir")));
});

test("parsers", () => {
  assert.deepEqual(parse_prompt("ton@db1: ~/proj"), { user: "ton", host: "db1", path: "~/proj" });
  assert.deepEqual(parse_prompt("ton@db1.example.com:/var/log"), { user: "ton", host: "db1.example.com", path: "/var/log" });
  assert.equal(parse_prompt("zsh"), null);
  assert.deepEqual(parse_prompt("[ton@db1 ~]$ ", { prompt: true }), { user: "ton", host: "db1", path: "~" });
  assert.deepEqual(parse_prompt("ton@db1:~/proj$", { prompt: true }), { user: "ton", host: "db1", path: "~/proj" });
  assert.deepEqual(parse_ssh_command("/usr/bin/ssh -p 2222 -i ~/k -A ton@db1"), { dest: "ton@db1", opts: ["-p", "2222", "-i", "~/k"] });
  assert.equal(parse_ssh_command("ssh db1 top"), null);
  assert.equal(parse_ssh_command("ssh -N -L 1:2:3 db1"), null);
  assert.equal(parse_ssh_command("sshd: foo"), null);
  assert.deepEqual(parse_ssh_command("ssh ton@db1 -p 2222"), { dest: "ton@db1", opts: ["-p", "2222"] });
  assert.equal(parse_ssh_command("ssh ton@db1 -p 2222 uptime"), null);
  assert.equal(parse_ssh_command("ssh -G db1"), null);
});

test("an SSH session is never guessed for a title that names another host", async () => {
  const saved = { exec: globalThis.muxy.exec, panes: globalThis.muxy.panes };
  const remoteBefore = current_remote();
  globalThis.muxy.panes = { list: async () => [{ id: "p1", title: "vim: ~/notes", isFocused: true }] };
  globalThis.muxy.exec = async (argv) => {
    const out = (stdout) => ({ stdout, stderr: "", exitCode: 0, timedOut: false, truncated: false });
    if (argv?.shell?.startsWith("ps ")) return out("-zsh\n/usr/bin/ssh ton@10.0.0.5\n");
    if (argv[0] === "hostname") return out("laptop\n");
    if (argv[0] === "ssh" && argv[1] === "-G") return out("hostname 10.0.0.5\n");
    if (argv[0] === "ssh" && argv.at(-1).includes("hostname")) return out("web-01\n");
    throw new Error(`unexpected exec ${JSON.stringify(argv)}`);
  };
  try {
    assert.equal(await detect_remote(), null);
  } finally {
    Object.assign(globalThis.muxy, saved);
    set_remote(remoteBefore);
  }
});

test("download streams a remote file to a local path", async () => {
  // A fake `ssh` on PATH that runs its last argument locally, like the mock above.
  const bin = mkdtempSync(join(tmpdir(), "fake-ssh-"));
  writeFileSync(join(bin, "ssh"), '#!/bin/sh\nfor last; do :; done\nexec sh -c "$last"\n', { mode: 0o755 });
  const base = globalThis.muxy.exec;
  globalThis.muxy.exec = async (opts, o) => {
    if (!opts?.shell) return base(opts, o);
    const r = spawnSync("sh", ["-c", opts.shell], { env: { ...process.env, ...opts.env, PATH: `${bin}:${process.env.PATH}` }, encoding: "utf8" });
    return { stdout: r.stdout, stderr: r.stderr, exitCode: r.status ?? 1, timedOut: false, truncated: false };
  };
  try {
    await fs.write("dl.txt", "payload ✓");
    const dest = join(root, "downloaded.bin");
    await fs.download("dl.txt", dest);
    assert.equal(readFileSync(dest, "utf8"), "payload ✓");
    await assert.rejects(fs.download("missing.txt", join(root, "nope.bin")));
    // The remote the file was picked on is used even after the tree moved on.
    const picked = current_remote();
    set_remote(null);
    try {
      await fs.download("dl.txt", join(root, "again.bin"), picked);
      assert.equal(readFileSync(join(root, "again.bin"), "utf8"), "payload ✓");
      await assert.rejects(fs.download("dl.txt", join(root, "local.bin")), /remote server/);
    } finally {
      set_remote(picked);
    }
    assert.ok(!existsSync(join(root, "nope.bin")));
    assert.ok(!existsSync(join(root, "nope.bin.muxy-part")));
  } finally {
    globalThis.muxy.exec = base;
  }
});
