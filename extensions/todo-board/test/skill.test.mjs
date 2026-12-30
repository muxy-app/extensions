import assert from "node:assert/strict";
import { test } from "node:test";
import { install_skill } from "../src/skill.js";

/** A project with the given folders and files, as `muxy.files` shows it. */
function project(folders = [], files = {}) {
  const dirs = new Set(folders);
  const data = { ...files };
  const muxy = {
    files: {
      list: async (path) => {
        if (!dirs.has(path)) throw new Error("no such folder");
        return Object.keys(data)
          .filter((file) => file.startsWith(`${path}/`))
          .map((file) => ({ name: file.slice(path.length + 1) }));
      },
      mkdir: async (path) => void dirs.add(path),
      read: async (path) => ({ content: data[path] }),
      write: async (path, text) => {
        assert.ok(dirs.has(path.slice(0, path.lastIndexOf("/"))), "folder made first");
        data[path] = text;
      },
    },
  };
  return { muxy, data };
}

const refuse = async () => false;
const SKILL = ".claude/skills/todo-board/SKILL.md";

test("a project without agent folders gets .claude/skills", async () => {
  const { muxy, data } = project();
  assert.deepEqual(await install_skill(muxy, "p", "new", refuse), { written: [SKILL], kept: [] });
  assert.equal(data[SKILL], "new");
});

test("every skills folder present gets the skill", async () => {
  const { muxy } = project([".claude", ".claude/skills", ".agents", ".agents/skills"]);
  const { written } = await install_skill(muxy, "p", "new", refuse);
  assert.deepEqual(written, [SKILL, ".agents/skills/todo-board/SKILL.md"]);
});

test("an agent folder without skills is where they are made", async () => {
  const { muxy } = project([".agents"]);
  assert.deepEqual((await install_skill(muxy, "p", "new", refuse)).written, [".agents/skills/todo-board/SKILL.md"]);
});

test("a skill edited by the user is only replaced when confirmed", async () => {
  const folders = [".claude", ".claude/skills", ".claude/skills/todo-board"];
  const { muxy, data } = project(folders, { [SKILL]: "mine" });
  assert.deepEqual(await install_skill(muxy, "p", "new", refuse), { written: [], kept: [SKILL] });
  assert.equal(data[SKILL], "mine");
  await install_skill(muxy, "p", "new", async () => true);
  assert.equal(data[SKILL], "new");
});
