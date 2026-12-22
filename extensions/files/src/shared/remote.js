// SSH-aware file access. The page has one "current remote": null means the
// project's own machine (every call goes to `muxy.files` / `muxy.exec`); a
// remote is `{ dest, opts, root, key }` and every call runs through `ssh`
// instead, with paths relative to the remote folder `root`.
//
// Detection (which terminal is in SSH, to which host, in which folder) lives in
// `detect_remote` and is pure parsing on top of `muxy.panes` and `ps`.

import { strip_slash } from "@/shared/paths";

let current = null;

export function set_remote(remote) {
  current = remote && remote.dest && remote.root ? remote : null;
}

export function current_remote() {
  return current;
}

/** What identifies a remote folder in storage keys and editor registrations. */
export function remote_key(remote) {
  return `ssh:${remote.dest}:${remote.root}`;
}

export function shq(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

// ---- Running things over ssh -----------------------------------------------------

const SSH_BASE = [
  "-T",
  "-o", "BatchMode=yes",
  "-o", "ConnectTimeout=10",
  "-o", "LogLevel=ERROR",
  "-o", "ControlMaster=auto",
  // In ~/.ssh, not the shared /tmp: %C doesn't include the local user, so
  // another account could plant a socket there first.
  "-o", "ControlPath=~/.ssh/muxy-files-%C",
  "-o", "ControlPersist=300",
];

function ssh_argv(remote, command) {
  return ["ssh", ...SSH_BASE, ...(remote.opts ?? []), remote.dest, command];
}

/** Runs `script` (POSIX sh) on the remote with `args` as $1, $2, … */
async function rsh(remote, script, args = [], { stdin, timeoutMs } = {}) {
  const command = `sh -c ${shq(script)} sh ${args.map(shq).join(" ")}`;
  const res = await muxy.exec(ssh_argv(remote, command), { stdin, timeoutMs });
  if (res.timedOut) throw new Error(`Timed out talking to ${remote.dest}`);
  return res;
}

function fail(res, fallback) {
  const text = String(res.stderr ?? "").trim();
  return new Error(text || fallback);
}

async function rsh_ok(remote, script, args, options) {
  const res = await rsh(remote, script, args, options);
  if (res.exitCode !== 0) throw fail(res, `ssh exited with ${res.exitCode}`);
  return res;
}

const CD = `R=$1; shift; cd -- "$R" || exit 1; `;

function b64_to_bytes(base64) {
  const decoded = atob(base64.replace(/\s+/g, ""));
  const bytes = new Uint8Array(decoded.length);
  for (let i = 0; i < decoded.length; i += 1) bytes[i] = decoded.charCodeAt(i);
  return bytes;
}

function text_to_b64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

// `muxy.exec` caps output at 4 MiB, and base64 (with its line breaks) grows a
// file by about 35%.
const MAX_BYTES = 3_000_000;

const remote_fs = {
  async list(remote, path) {
    const res = await rsh_ok(
      remote,
      `${CD}d=$1; cd -- "./$d" 2>/dev/null || { echo "Cannot open folder $d" >&2; exit 1; }
for f in .[!.]* ..?* *; do
  [ -e "$f" ] || [ -L "$f" ] || continue
  if [ -d "$f" ]; then printf 'd\\t%s\\n' "$f"; else printf 'f\\t%s\\n' "$f"; fi
done`,
      [remote.root, strip_slash(path)],
    );
    const base = strip_slash(path);
    return res.stdout
      .split("\n")
      .filter((line) => line.length > 2)
      .map((line) => {
        const name = line.slice(2);
        return { name, path: base ? `${base}/${name}` : name, isDirectory: line[0] === "d", isIgnored: false };
      });
  },

  async read(remote, path) {
    const rel = strip_slash(path);
    const res = await rsh_ok(
      remote,
      `${CD}f=$1; [ -f "$f" ] || { echo "Not a file: $f" >&2; exit 1; }; s=$(wc -c < "$f"); [ "$s" -le ${MAX_BYTES} ] || { echo "File is larger than 3 MB" >&2; exit 2; }; base64 < "$f"`,
      [remote.root, rel],
    );
    if (res.truncated) throw new Error("File is too large to open over SSH");
    const bytes = b64_to_bytes(res.stdout);
    return { path: rel, content: new TextDecoder().decode(bytes), size: bytes.length };
  },

  async readBase64(remote, path) {
    const res = await rsh_ok(remote, `${CD}base64 < "$1"`, [remote.root, strip_slash(path)]);
    if (res.truncated) throw new Error("File is too large to open over SSH");
    return res.stdout.replace(/\s+/g, "");
  },

  async stat(remote, path) {
    const rel = strip_slash(path);
    const res = await rsh_ok(
      remote,
      `${CD}f=$1; if [ -d "$f" ]; then echo d; elif [ -e "$f" ]; then echo f; else echo "No such file: $f" >&2; exit 1; fi; wc -c < "$f" 2>/dev/null || echo 0`,
      [remote.root, rel || "."],
    );
    const [kind, size] = res.stdout.trim().split("\n");
    return { path: rel, name: rel.slice(rel.lastIndexOf("/") + 1), isDirectory: kind === "d", size: Number(size) || 0 };
  },

  async write(remote, path, contents) {
    await rsh_ok(
      remote,
      `${CD}f=$1; if echo | base64 -d >/dev/null 2>&1; then base64 -d > "$f"; else base64 -D > "$f"; fi`,
      [remote.root, strip_slash(path)],
      { stdin: text_to_b64(String(contents ?? "")) },
    );
  },

  async mkdir(remote, path) {
    await rsh_ok(remote, `${CD}mkdir -- "$1"`, [remote.root, strip_slash(path)]);
  },

  async rename(remote, path, newName) {
    const from = strip_slash(path);
    const slash = from.lastIndexOf("/");
    const to = slash === -1 ? newName : `${from.slice(0, slash)}/${newName}`;
    await rsh_ok(
      remote,
      `${CD}[ -e "$2" ] || [ -L "$2" ] && { echo "“$2” already exists" >&2; exit 1; }; mv -- "$1" "$2"`,
      [remote.root, from, to],
    );
    return { path: to };
  },

  async move(remote, paths, into) {
    const dest = strip_slash(into);
    const list = paths.map(strip_slash);
    await rsh_ok(
      remote,
      `${CD}d=\${1:-.}; shift; for p in "$@"; do [ -e "$d/$(basename "$p")" ] && { echo "“$(basename "$p")” already exists in the destination" >&2; exit 1; }; done; mv -- "$@" "$d/"`,
      [remote.root, dest, ...list],
    );
    return list.map((p) => (dest ? `${dest}/` : "") + p.slice(p.lastIndexOf("/") + 1));
  },

  async delete(remote, paths) {
    await rsh_ok(remote, `${CD}rm -rf -- "$@"`, [remote.root, ...paths.map(strip_slash)]);
  },

  /**
   * Streams a remote file to `localPath` on this computer. Goes through a shell
   * redirect rather than `muxy.exec` output, so it has no size cap, and a
   * temp file so a failed transfer never leaves a partial file behind.
   */
  async download(remote, path, localPath) {
    const rel = strip_slash(path);
    const remoteCmd = `cd ${shq(remote.root)} && [ -f ${shq(rel)} ] && cat -- ${shq(rel)}`;
    const ssh = ssh_argv(remote, remoteCmd).map(shq).join(" ");
    const res = await muxy.exec({
      shell: `tmp="$MUXY_DL_DEST.muxy-part"; if ${ssh} > "$tmp"; then mv -f -- "$tmp" "$MUXY_DL_DEST"; else rm -f -- "$tmp"; exit 1; fi`,
      env: { MUXY_DL_DEST: localPath },
      timeoutMs: 300000,
    });
    if (res.timedOut) {
      // The shell was killed before it could clean up after itself.
      await muxy.exec(["rm", "-f", "--", `${localPath}.muxy-part`]).catch(() => undefined);
      throw new Error(`Timed out downloading from ${remote.dest}`);
    }
    if (res.exitCode !== 0) throw fail(res, `Download failed (ssh exited with ${res.exitCode})`);
  },

  /** argv run inside the remote folder. */
  async run(remote, argv, { stdin } = {}) {
    const res = await muxy.exec(ssh_argv(remote, `cd ${shq(remote.root)} && ${argv.map(shq).join(" ")}`), { stdin });
    return res;
  },

  async gitStatus(remote) {
    const res = await rsh_ok(
      remote,
      `${CD}p=$(git rev-parse --show-prefix 2>/dev/null) || exit 3; printf '%s\\n' "$p"; git status --porcelain=v1 --untracked-files=all 2>/dev/null`,
      [remote.root],
    );
    const lines = res.stdout.split("\n");
    const prefix = lines.shift() ?? "";
    const staged = [];
    const unstaged = [];
    for (const line of lines) {
      if (line.length < 4) continue;
      const x = line[0];
      const y = line[1];
      let path = line.slice(3);
      const arrow = path.indexOf(" -> ");
      if (arrow !== -1) path = path.slice(arrow + 4);
      if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1);
      if (prefix) {
        if (!path.startsWith(prefix)) continue;
        path = path.slice(prefix.length);
      }
      if (x === "?" && y === "?") unstaged.push({ path, status: "?" });
      else {
        if (x !== " ") staged.push({ path, status: x });
        if (y !== " ") unstaged.push({ path, status: y });
      }
    }
    return { stagedFiles: staged, unstagedFiles: unstaged };
  },
};

// ---- The facade the panel and editor use -------------------------------------------

/** Same shapes as `muxy.files`, routed to the current remote when there is one. */
export const fs = {
  list: (path) => (current ? remote_fs.list(current, path) : muxy.files.list(strip_slash(path))),
  read: (path) => (current ? remote_fs.read(current, path) : muxy.files.read(path)),
  stat: (path) => (current ? remote_fs.stat(current, path) : muxy.files.stat(path)),
  write: (path, contents) => (current ? remote_fs.write(current, path, contents) : muxy.files.write(path, contents)),
  mkdir: (path) => (current ? remote_fs.mkdir(current, path) : muxy.files.mkdir(path)),
  rename: (path, name) => (current ? remote_fs.rename(current, path, name) : muxy.files.rename(path, name)),
  move: (paths, into) => (current ? remote_fs.move(current, paths, into) : muxy.files.move(paths, into)),
  delete: (paths) => (current ? remote_fs.delete(current, paths) : muxy.files.delete(paths)),
  /** Runs argv in the project folder, or in the remote folder. */
  run: (argv, options) => (current ? remote_fs.run(current, argv, options) : muxy.exec(argv, options)),
  /** `remote` is the one the file was picked on: the tree may have moved on since. */
  download: (path, localPath, remote = current) => {
    if (!remote) return Promise.reject(new Error("Download only works for files on a remote server"));
    return remote_fs.download(remote, path, localPath);
  },
  readBase64: (path) => (current ? remote_fs.readBase64(current, path) : null),
  gitStatus: () => (current ? remote_fs.gitStatus(current) : muxy.git.status({ local: true })),
};

// ---- Detecting an SSH terminal ----------------------------------------------------

// `user@host: ~/dir`, `user@host:~/dir`, `user@host /var/log`
const TITLE_RE = /^(?:(?<user>[^@\s:]+)@)?(?<host>[A-Za-z0-9_.-]+)\s*:\s*(?<path>(?:~|\/).*)$/;
const PROMPT_RE = /(?<user>[A-Za-z0-9_.-]+)@(?<host>[A-Za-z0-9_.-]+)[: ]\s*(?<path>(?:~|\/)[^\s$#%>\]]*)\s*\]?\s*[$#%>]\s*$/;

/** `{ user, host, path }` from a terminal title or prompt line, or null. */
export function parse_prompt(text, { prompt = false } = {}) {
  const match = String(text ?? "").trim().match(prompt ? PROMPT_RE : TITLE_RE);
  if (!match) return null;
  const { user, host, path } = match.groups;
  return { user: user ?? null, host, path: path.trim() };
}

const WITH_ARG = new Set("bcDEeFIiJLlmOopQRSWw".split(""));
const KEEP_OPTS = new Set(["p", "i", "l", "J", "F", "o"]);

/** The destination and reusable options of an interactive `ssh` command line, or null. */
export function parse_ssh_command(command) {
  const words = String(command).trim().split(/\s+/);
  if (!/(^|\/)ssh$/.test(words[0])) return null;
  const opts = [];
  let dest = null;
  for (let i = 1; i < words.length; i += 1) {
    const word = words[i];
    const option = word.startsWith("-") && word !== "-";
    // ssh reads options after the destination too (`ssh host -p 22`); anything
    // else there is a remote command: not an interactive login.
    if (dest !== null && !option) return null;
    if (!option) {
      dest = word;
      continue;
    }
    const flag = word[1];
    if ("NWOfMGQV".includes(flag)) return null;
    if (WITH_ARG.has(flag)) {
      const value = word.length > 2 ? word.slice(2) : words[(i += 1)];
      if (value === undefined) return null;
      if (KEEP_OPTS.has(flag)) opts.push(`-${flag}`, value);
    } else if (flag === "4" || flag === "6") {
      opts.push(word);
    }
  }
  return dest ? { dest, opts } : null;
}

const short = (host) => String(host).toLowerCase().split(".")[0];

let localHost = null;
async function local_host(request) {
  if (localHost === null) {
    try {
      const res = (await request) ?? (await muxy.exec(["hostname", "-s"]));
      localHost = res.exitCode === 0 ? short(res.stdout.trim()) : "";
    } catch {
      localHost = "";
    }
  }
  return localHost;
}

async function ssh_sessions() {
  try {
    // Only this user's processes: options are reused, and another account's
    // `-o ProxyCommand=…` would otherwise run as this user.
    const res = await muxy.exec({ shell: 'ps -o command= -U "$(id -u)"' });
    return res.stdout.split("\n").map(parse_ssh_command).filter((s) => s && !s.opts.some((o) => o.includes("muxy-files")));
  } catch {
    return [];
  }
}

function dest_host(dest) {
  return dest.includes("@") ? dest.slice(dest.lastIndexOf("@") + 1) : dest;
}

async function resolve_host(session) {
  try {
    const res = await muxy.exec(["ssh", "-G", ...session.opts, session.dest]);
    const line = res.stdout.split("\n").find((l) => l.startsWith("hostname "));
    return line ? line.slice(9).trim() : null;
  } catch {
    return null;
  }
}

// The remote's own hostname per session, cached briefly: asked over ssh.
const REMOTE_NAME_MS = 30000;
const remoteNames = new Map();

function remote_hostname(session) {
  const key = [session.dest, ...session.opts].join("\0");
  const hit = remoteNames.get(key);
  if (hit && Date.now() - hit.at < REMOTE_NAME_MS) return hit.name;
  const name = rsh_ok(session, "hostname")
    .then((res) => short(res.stdout.trim()) || null)
    .catch(() => null);
  remoteNames.set(key, { name, at: Date.now() });
  return name;
}

async function match_session(sessions, host) {
  const wanted = short(host);
  const direct = sessions.find((s) => short(dest_host(s.dest)) === wanted);
  if (direct) return direct;
  for (const session of sessions) {
    const hostname = await resolve_host(session);
    if (hostname && short(hostname) === wanted) return session;
  }
  // An alias to an IP, say: ask each host its name. Never guess: a local title
  // like `vim: ~/x`, or a second hop from a jump host, must not pick a session.
  for (const session of sessions) {
    if ((await remote_hostname(session)) === wanted) return session;
  }
  return null;
}

async function pane_path(pane, title) {
  if (title?.path) return title.path;
  try {
    const screen = await muxy.panes.readScreen(pane.id, 40);
    const lines = String(screen).split("\n").map((l) => l.trimEnd()).filter(Boolean);
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 3); i -= 1) {
      const parsed = parse_prompt(lines[i], { prompt: true });
      if (parsed) return parsed.path;
    }
  } catch {}
  return null;
}

async function resolve_root(session, wanted) {
  const script = `case $1 in "~") d=$HOME;; "~/"*) d=$HOME/\${1#"~/"};; *) d=$1;; esac; cd -- "$d" 2>/dev/null || cd -- "$HOME" || exit 1; pwd`;
  const res = await rsh_ok({ dest: session.dest, opts: session.opts }, script, [wanted || "~"]);
  return res.stdout.trim();
}

/** The open terminal panes, or null when the host can't list them. */
export async function list_panes() {
  try {
    return await muxy.panes.list();
  } catch {
    return null;
  }
}

/**
 * The remote the focused terminal is in, as `{ dest, opts, root, key }`, or
 * null when it is a local terminal. Throws when an SSH terminal is found but
 * the folder can't be reached non-interactively (so the caller can say why).
 * `listed` (from `list_panes()`) and `hostname` (from `hostname -s`) are calls
 * already made, to take over.
 */
export async function detect_remote(listed = null, hostname = null) {
  const panes = await (listed ?? list_panes());
  const pane = panes?.find((p) => p.isFocused) ?? null;
  if (!pane) return null;
  const parsed = parse_prompt(pane.title);
  if (!parsed) return null;
  if (short(parsed.host) === (await local_host(hostname))) return null;
  const session = await match_session(await ssh_sessions(), parsed.host);
  if (!session) return null;
  const wanted = await pane_path(pane, parsed);
  const root = await resolve_root(session, wanted);
  if (!root) return null;
  const remote = { dest: session.dest, opts: session.opts, root };
  return { ...remote, key: remote_key(remote) };
}
