// The manifest is read from the asset host directly: petdex.dev/api/manifest
// redirects there, and Muxy does not follow redirects to another host.
export const MANIFEST_URL = "https://assets.petdex.dev/manifests/petdex-v1.json";
export const ASSET_PREFIX = "https://assets.petdex.dev/";

// muxy.http.fetch only returns text, so sprites are downloaded with curl and
// handed to the page as base64. The command never changes (the pet goes through
// the environment), so the user only has to allow it once.
export const SPRITE_COMMAND = [
  "set -e",
  'dir="$HOME/.cache/muxy-coding-pet"',
  'mkdir -p "$dir"',
  'file="$dir/$PET_KEY"',
  'if [ ! -s "$file" ]; then curl -fsSL --proto =https --max-filesize 3140000 -o "$file.$$" "$PET_URL"; mv "$file.$$" "$file"; fi',
  'base64 < "$file" | tr -d "\\n"',
].join("; ");

// On Windows, Muxy runs shell commands with cmd.exe, so the same steps are
// written for PowerShell. It has no double quotes, to survive argument quoting.
const WINDOWS_SPRITE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$dir = Join-Path $env:USERPROFILE '.cache\\muxy-coding-pet'",
  "New-Item -ItemType Directory -Force $dir | Out-Null",
  "$file = Join-Path $dir $env:PET_KEY",
  "if (!(Test-Path $file) -or (Get-Item $file).Length -eq 0) { $part = $file + '.' + $PID; curl.exe -fsSL --proto '=https' --max-filesize 3140000 -o $part $env:PET_URL; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; Move-Item -Force $part $file }",
  "[Console]::Out.Write([Convert]::ToBase64String([IO.File]::ReadAllBytes($file)))",
].join("; ");

// The command runs on the project's server, so its path tells which system that
// is, also for a remote project.
export function spriteCommand(projectPath) {
  if (!/^([A-Za-z]:|\\\\)/.test(projectPath ?? "")) return { shell: SPRITE_COMMAND };
  return { argv: ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", WINDOWS_SPRITE_SCRIPT] };
}

// Row of each animation in a Petdex sprite sheet.
const ROWS = { idle: 0, waving: 3, jumping: 4, waiting: 6, running: 7 };

const ANIMATIONS = {
  idle: { row: ROWS.idle, frameMs: 220 },
  working: { row: ROWS.running, frameMs: 120 },
  waiting: { row: ROWS.waiting, frameMs: 180 },
  happy: { row: ROWS.jumping, frameMs: 140 },
  sleeping: { row: ROWS.idle, frameMs: 600 },
  petted: { row: ROWS.waving, frameMs: 140 },
};

export function animationFor(mood) {
  return ANIMATIONS[mood] ?? ANIMATIONS.idle;
}

// Sheets are 8 columns of 192x208 frames, possibly scaled.
export function frameSize(sheetWidth) {
  const width = Math.floor(sheetWidth / 8);
  return { width, height: Math.round((width * 208) / 192) };
}

// Cache file name for a sprite, or null when the URL is not one we download.
export function spriteKey(url) {
  if (typeof url !== "string" || !url.startsWith(ASSET_PREFIX)) return null;
  const match = /\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\.(webp|png)$/.exec(url);
  return match ? `${match[1]}.${match[2]}.${match[3]}` : null;
}

export function dataUrl(base64, key) {
  const type = key.endsWith(".png") ? "image/png" : "image/webp";
  return `data:${type};base64,${base64.replace(/\s+/g, "")}`;
}

export function parseManifest(text) {
  const pets = JSON.parse(text).pets;
  if (!Array.isArray(pets)) throw new Error("unexpected manifest");
  return pets
    .filter((p) => spriteKey(p.spritesheetUrl))
    .map((p) => ({
      slug: String(p.slug),
      name: String(p.displayName ?? p.slug),
      kind: String(p.kind ?? ""),
      author: String(p.submittedBy ?? ""),
      url: p.spritesheetUrl,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function searchPets(pets, query, limit = 100) {
  const needle = query.trim().toLowerCase();
  const found = needle
    ? pets.filter((p) => `${p.name} ${p.slug} ${p.kind}`.toLowerCase().includes(needle))
    : pets;
  return { total: found.length, pets: found.slice(0, limit) };
}
