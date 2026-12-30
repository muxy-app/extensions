// The project's files, through `muxy.files`.

const SKIPPED_FOLDERS = new Set([".git", "node_modules"]);
const MAX_FOLDERS = 2000;

const parent_of = (path) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const name_of = (path) => path.slice(path.lastIndexOf("/") + 1);

/**
 * Files of one project. Calls name the project, so a write that is still
 * waiting when the user switches projects can't land in the other one.
 */
export function project_files(muxy, project) {
  const options = { project };
  return {
    async read(path) {
      try {
        return (await muxy.files.read(path, options)).content;
      } catch (error) {
        // The error doesn't say whether the file is missing or unreadable.
        const siblings = await muxy.files.list(parent_of(path), options).catch(() => null);
        if (siblings && !siblings.some((entry) => entry.name === name_of(path))) return null;
        throw error;
      }
    },
    async write(path, text) {
      await muxy.files.write(path, text, options);
    },
  };
}

/** The root's task file: TODO.md, else TASKS.md, in whatever case it is spelled. */
export async function default_path(muxy, project) {
  const entries = await muxy.files.list("", { project }).catch(() => []);
  const named = (pattern) => entries.find((entry) => !entry.isDirectory && pattern.test(entry.name))?.name;
  return named(/^todo\.md$/i) ?? named(/^tasks\.md$/i) ?? "TODO.md";
}

/** Emits the project's Markdown files folder by folder, nearest to the root first. */
export async function each_markdown_file(muxy, project, emit) {
  const folders = [""];
  for (let i = 0; i < folders.length && i < MAX_FOLDERS; i += 1) {
    const entries = await muxy.files.list(folders[i], { project }).catch(() => []);
    const found = [];
    for (const { name, path, isDirectory, isIgnored } of entries) {
      if (!isDirectory) {
        if (/\.(?:md|markdown)$/i.test(name)) found.push(path);
      } else if (!isIgnored && !SKIPPED_FOLDERS.has(name)) {
        folders.push(path);
      }
    }
    if (found.length) await emit(found);
  }
}

/** Whether a `file.changed` event may be about `path`: the file itself, or the whole project. */
export function concerns(event, path) {
  const changed = String(event?.path ?? "").replaceAll("\\", "/");
  const root = String(event?.projectPath ?? "").replaceAll("\\", "/");
  return changed === root || changed === path || changed.endsWith(`/${path}`);
}
