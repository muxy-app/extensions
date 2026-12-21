import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { buildSync } from "esbuild";

const root = new URL("../", import.meta.url);
const { muxy: manifest } = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
const scripts = new Map();

function script(id) {
  if (!scripts.has(id)) {
    const { action } = manifest.commands.find((command) => command.id === id);
    assert.equal(action.kind, "runScript");
    const build = buildSync({
      entryPoints: [fileURLToPath(new URL(action.script, root))],
      alias: { "@": fileURLToPath(new URL("src", root)) },
      bundle: true,
      format: "iife",
      write: false,
    });
    scripts.set(id, build.outputFiles[0].text);
  }
  return scripts.get(id);
}

const github = "https://github.com/me/repo/pull/42";
const forgejo = "https://code.example.org/me/repo/pulls/8";
const branch = "git branch --show-current";
const origin = "git remote get-url origin";
const view = "gh pr view --json url";
const tea = {
  [origin]: "git@ssh.example.org:me/repo.git",
  "tea login list --output json": [{ url: "https://code.example.org", ssh_host: "ssh.example.org" }],
};

function run(id, replies = {}, saved = null) {
  const outputs = { [branch]: "feature/git\n", [origin]: "git@github.com:me/repo.git\n", [view]: { url: github }, ...replies };
  const result = { opened: [], copied: [], notices: [], errors: [], commands: [], dirs: [] };
  const muxy = {
    panes: { list: () => [{ worktreeID: "w", isFocused: true, workingDirectory: "/project/nested" }] },
    worktrees: { list: () => [{ id: "w", isActive: true, path: "/project" }] },
    storage: { get: () => saved },
    app: { openExternal: (url) => result.opened.push(url) },
    clipboard: { writeText: (text) => result.copied.push(text) },
    toast: ({ body }) => result.notices.push(body),
    dialog: { alert: ({ message }) => result.errors.push(message) },
    exec(argv, { cwd }) {
      const command = argv.join(" ");
      result.commands.push(command);
      result.dirs.push(cwd);
      const value = outputs[command.startsWith("tea pr list ") ? "tea pr list" : command];
      if (value === undefined || value instanceof Error) return { exitCode: 1, stderr: value?.message ?? command };
      return { exitCode: 0, stdout: typeof value === "string" ? value : JSON.stringify(value) };
    },
  };
  runInNewContext(script(id), { muxy });
  return result;
}

test("Show PR opens the focused repository's PR without a panel", () => {
  const result = run("show-pr", {}, { root: "/old", forDir: "/old" });
  assert.deepEqual(result.opened, [github]);
  assert.deepEqual(result.copied, []);
  assert.deepEqual(result.commands, [branch, origin, view]);
  assert.deepEqual([...new Set(result.dirs)], ["/project/nested"]);
});

test("Copy PR Link follows a pinned worktree and leaves the browser alone", () => {
  const result = run("copy-pr-link", {}, { root: "/pinned", forDir: "/project/nested" });
  assert.deepEqual(result.copied, [github]);
  assert.deepEqual(result.opened, []);
  assert.deepEqual([...new Set(result.dirs)], ["/pinned"]);
});

test("Copy Branch Name only reads the local branch", () => {
  const result = run("copy-branch-name");
  assert.deepEqual(result.copied, ["feature/git"]);
  assert.deepEqual(result.commands, [branch]);
});

test("a missing PR leaves the browser and clipboard untouched", () => {
  for (const id of ["show-pr", "copy-pr-link"]) {
    const result = run(id, { [view]: new Error("no pull requests found for branch feature/git") });
    assert.match(result.notices[0], /No pull request.*feature\/git/);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.opened, []);
    assert.deepEqual(result.copied, []);
  }
});

test("detached HEAD stops before querying a remote or copying", () => {
  const result = run("show-pr", { [branch]: "" });
  assert.match(result.notices[0], /detached/);
  assert.deepEqual(result.commands, [branch]);
  assert.deepEqual(run("copy-branch-name", { [branch]: "" }).copied, []);
});

test("a folder outside Git or a repo without remotes shows a notification", () => {
  const outside = run("show-pr", { [branch]: new Error("fatal: not a git repository") });
  assert.match(outside.notices[0], /not a Git repository/);
  assert.deepEqual(outside.commands, [branch]);
  const local = run("copy-pr-link", { [origin]: new Error("No such remote"), [view]: new Error("no git remotes found") });
  assert.match(local.notices[0], /No pull request/);
  assert.deepEqual(local.copied, []);
});

test("lookup failures and invalid links are distinct from a missing PR", () => {
  const failure = run("show-pr", { [view]: new Error("Authentication required") });
  assert.deepEqual(failure.errors, ["Authentication required"]);
  const invalid = run("show-pr", { [view]: { url: "file:///tmp/pr" } });
  assert.deepEqual(invalid.opened, []);
  assert.match(invalid.errors[0], /web link/);
});

test("tea finds the current branch in a fork and honors a checked-out PR number", () => {
  const matches = [{ head: "other", url: "https://example.org/1" }, { head: "me:feature/git", url: forgejo }];
  assert.deepEqual(run("show-pr", { ...tea, "tea pr list": matches }).opened, [forgejo]);
  const result = run("copy-pr-link", {
    ...tea,
    [branch]: "pr/8",
    "git config --get branch.pr/8.muxy-pr-number": "8\n",
    "tea pr 8 --output json": { html_url: forgejo },
  });
  assert.deepEqual(result.copied, [forgejo]);
});
