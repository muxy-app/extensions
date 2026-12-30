// Installs the agent skill into the project's skills folders. It has no DOM
// dependency: `muxy` is passed in.

// Where agents look for a project's skills, the default first.
const HOMES = [".claude", ".agents", ".codex", ".cursor"];

/** A folder's entries, or null when there is no such folder. */
const list = (muxy, path, project) => muxy.files.list(path, { project }).catch(() => null);

/**
 * The `skills` folders the project has. Without any, the one to create: in the
 * first agent folder present, else `.claude`.
 */
async function skill_folders(muxy, project) {
  const found = [];
  for (const home of HOMES) {
    if (await list(muxy, `${home}/skills`, project)) found.push(`${home}/skills`);
  }
  if (found.length) return found;
  for (const home of HOMES) {
    if (await list(muxy, home, project)) return [`${home}/skills`];
  }
  return [`${HOMES[0]}/skills`];
}

async function make_folders(muxy, path, project) {
  const parts = path.split("/");
  for (let i = 1; i <= parts.length; i += 1) {
    const folder = parts.slice(0, i).join("/");
    if (!(await list(muxy, folder, project))) await muxy.files.mkdir(folder, { project });
  }
}

/**
 * Writes `text` as the todo-board skill of each skills folder. A different
 * SKILL.md already there is replaced only if `confirm(paths)` resolves to true.
 * Resolves to the paths written and those left as they were.
 */
export async function install_skill(muxy, project, text, confirm) {
  const targets = [];
  for (const skills of await skill_folders(muxy, project)) {
    const folder = `${skills}/todo-board`;
    const path = `${folder}/SKILL.md`;
    const present = (await list(muxy, folder, project))?.some((entry) => entry.name === "SKILL.md");
    const current = present ? (await muxy.files.read(path, { project })).content : null;
    targets.push({ folder, path, current });
  }
  const changed = targets.filter((target) => target.current !== null && target.current !== text).map((target) => target.path);
  const replace = changed.length > 0 && (await confirm(changed));

  const written = [];
  const kept = [];
  for (const { folder, path, current } of targets) {
    if (current === text || (current !== null && !replace)) {
      kept.push(path);
      continue;
    }
    await make_folders(muxy, folder, project);
    await muxy.files.write(path, text, { project });
    written.push(path);
  }
  return { written, kept };
}
