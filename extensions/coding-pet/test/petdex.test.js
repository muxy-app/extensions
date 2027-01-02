import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { animationFor, frameSize, parseManifest, searchPets, spriteCommand, spriteKey } from "../src/shared/petdex.js";

const url = "https://assets.petdex.dev/pets/boba-1a2b/sprite.webp";

test("only sprites on the asset host get a cache key", () => {
  assert.equal(spriteKey(url), "boba-1a2b.sprite.webp");
  assert.equal(spriteKey("https://example.com/pets/boba/sprite.webp"), null);
  assert.equal(spriteKey("https://assets.petdex.dev/pets/../sprite.webp"), null);
  assert.equal(spriteKey(undefined), null);
});

test("manifest entries are filtered and searchable", () => {
  const pets = parseManifest(
    JSON.stringify({
      pets: [
        { slug: "boba", displayName: "Boba", kind: "creature", spritesheetUrl: url },
        { slug: "bad", displayName: "Bad", spritesheetUrl: "http://example.com/a.webp" },
      ],
    }),
  );
  assert.deepEqual(pets.map((p) => p.slug), ["boba"]);
  assert.equal(searchPets(pets, "CREAT").total, 1);
  assert.equal(searchPets(pets, "cat").total, 0);
});

test("frames follow the sheet width and mood", () => {
  assert.deepEqual(frameSize(1536), { width: 192, height: 208 });
  assert.equal(animationFor("working").row, 7);
  assert.equal(animationFor("unknown").row, 0);
});

test("the sprite command runs on this system and prints the cached sprite", (t) => {
  const home = mkdtempSync(join(tmpdir(), "coding pet "));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cache = join(home, ".cache", "muxy-coding-pet");
  mkdirSync(cache, { recursive: true });
  const sprite = Buffer.from(Array.from({ length: 300 }, (_, i) => i % 256));
  writeFileSync(join(cache, "boba.sprite.webp"), sprite);

  const command = spriteCommand(process.cwd());
  const [program, ...args] = command.argv ?? ["sh", "-c", command.shell];
  const env = { ...process.env, HOME: home, USERPROFILE: home, PET_KEY: "boba.sprite.webp", PET_URL: url };

  const output = execFileSync(program, args, { env, encoding: "utf8" });

  assert.equal(output, sprite.toString("base64"));
});
