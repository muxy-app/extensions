import * as git from "@/core/git";
import { forgeFor } from "@/core/forge";
import { chunk, mapLimit } from "@/core/read-files";
import { binaryPatch, looksBinary, untrackedPatch } from "@/diff/patch";

const UNTRACKED_LIMIT = 300;
const UNTRACKED_BATCH = 25;
const UNTRACKED_READS = 12;
const UNTRACKED_MAX_BYTES = 1024 * 1024;

const readBatch = (paths) => git.readFiles(paths, UNTRACKED_MAX_BYTES + 1).catch(() => paths.map(() => ({ state: "missing" })));

function filePatch(path, { state, content }) {
  if (state !== "ok" || content.length > UNTRACKED_MAX_BYTES || looksBinary(content)) return binaryPatch(path);
  return untrackedPatch(path, content);
}

async function untrackedPatches(paths) {
  const files = (await mapLimit(chunk(paths, UNTRACKED_BATCH), UNTRACKED_READS, readBatch)).flat();
  const missing = [...files.keys()].filter((index) => files[index].state === "missing");
  await mapLimit(missing, UNTRACKED_READS, async (index) => ([files[index]] = await readBatch([paths[index]])));
  return paths.map((path, index) => filePatch(path, files[index]));
}

async function working() {
  const [patches, status] = await Promise.all([git.workingPatches(), git.readStatus()]);
  const untracked = status.unstaged.filter((entry) => entry.code === "U").map((entry) => entry.path);
  const extra = await untrackedPatches(untracked.slice(0, UNTRACKED_LIMIT));
  const notes = [];
  if (untracked.length > UNTRACKED_LIMIT) notes.push(`${untracked.length - UNTRACKED_LIMIT} more untracked files aren't shown.`);
  if (patches.truncated) notes.push("The diff is too large and was cut short.");
  if (status.conflicts.length) notes.push(`${status.conflicts.length} conflicted file${status.conflicts.length === 1 ? "" : "s"}: open ${status.conflicts.length === 1 ? "it" : "them"} in the editor to resolve.`);
  return {
    title: "Changes",
    icon: "file",
    groups: [
      { id: "staged", label: "Staged Changes", patch: patches.staged },
      { id: "unstaged", label: "Changes", patch: patches.unstaged + extra.join("") },
    ],
    notes,
    empty: "Your working tree is clean.",
    status,
  };
}

async function commit(hash) {
  const { details, patch } = await git.commitShow(hash);
  return {
    title: `${details.shortHash} ${details.subject}`,
    icon: "history",
    groups: [{ id: "commit", label: "", patch }],
    notes: details.parents.length > 1 ? [`Merge commit: changes against the first parent ${details.parents[0].slice(0, 7)}.`] : [],
    info: { kind: "commit", details },
    empty: "This commit has no file changes.",
  };
}

async function pr(root, number) {
  const forge = await forgeFor(root);
  const [details, patch] = await Promise.all([forge.api.details(number).catch(() => null), forge.api.diff(number)]);
  return {
    title: details ? `#${number} ${details.title}` : `#${number}`,
    icon: "pr",
    groups: [{ id: "pr", label: "", patch }],
    notes: [],
    info: details ? { kind: "pr", details, forge: forge.kind } : null,
    empty: "This pull request has no changes against its base branch.",
  };
}

async function range(spec, title) {
  const patch = await git.rangePatch(spec);
  return { title: title || spec, icon: "history", groups: [{ id: "range", label: "", patch }], notes: [], empty: "There are no changes in this range." };
}

export function loadSource(root, data) {
  if (data.source === "commit" && data.hash) return commit(data.hash);
  if (data.source === "pr" && data.number) return pr(root, Number(data.number));
  if (data.source === "range" && data.range) return range(data.range, data.title);
  return working();
}
