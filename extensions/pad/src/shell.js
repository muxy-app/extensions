// File operations for the notes folder. Each call is a fixed zsh script; paths and
// content never get interpolated into the script text. Paths arrive as positional args,
// note content goes through stdin.

const zsh = (script, ...args) => ({ argv: ["zsh", "-c", script, "zsh", ...args] });

// Prints the folder with a leading ~ replaced by the home folder.
export const expandHomeCall = (dir) => zsh('print -r -- "${1/#\\~/$HOME}"', dir);

export const listCall = (dir) =>
  zsh(
    [
      "setopt NULL_GLOB",
      'cd -- "$1" 2>/dev/null || exit 0',
      "for f in *.md; do",
      '  printf "%s\\t%s\\n" "$(stat -f %m -- "$f")" "$f"',
      "done",
    ].join("\n"),
    dir,
  );

export const readCall = (path) => zsh('cat -- "$1"', path);

export function writeCall(path, content) {
  const call = zsh('tmp="$1.tmp.$$"; cat > "$tmp" && mv -f -- "$tmp" "$1"', path);
  return { ...call, stdin: content };
}

// Modification time in seconds, used for conflict detection.
export const statCall = (path) => zsh('stat -f %m -- "$1"', path);

// Never overwrites an existing file.
export const renameCall = (dir, from, to) => zsh('mv -n -- "$1/$2" "$1/$3"', dir, from, to);

// Moves to <dir>/.trash with a timestamp prefix; nothing is deleted for good.
export const trashCall = (dir, name) =>
  zsh(
    'mkdir -p -- "$1/.trash" && mv -- "$1/$2" "$1/.trash/$(date +%Y%m%d%H%M%S)-$2"',
    dir,
    name,
  );

export function parseList(stdout) {
  return stdout
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const tab = line.indexOf("\t");
      return { name: line.slice(tab + 1), mtime: Number(line.slice(0, tab)) * 1000 };
    });
}
