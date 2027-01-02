import { animationFor, dataUrl, frameSize, spriteCommand, spriteKey } from "../shared/petdex.js";

async function download(pet) {
  const key = spriteKey(pet.url);
  if (!key) throw new Error("unsupported sprite URL");
  const project = (await muxy.projects.list()).find((p) => p.isActive);
  const result = await muxy.exec({
    ...spriteCommand(project?.path),
    env: { PET_KEY: key, PET_URL: pet.url },
    timeoutMs: 60000,
  });
  if (result.exitCode !== 0) throw new Error(result.stderr || "download failed");
  if (result.truncated) throw new Error("sprite is too large");
  const image = new Image();
  image.src = dataUrl(result.stdout, key);
  await image.decode();
  return image;
}

// Rows are padded with empty cells, so count the frames that have pixels.
function countFrames(image, size) {
  const sheet = document.createElement("canvas");
  sheet.width = image.width;
  sheet.height = image.height;
  const context = sheet.getContext("2d", { willReadFrequently: true });
  context.drawImage(image, 0, 0);
  const rows = Math.floor(image.height / size.height);
  return Array.from({ length: rows }, (_, row) => {
    let count = 0;
    while (count < 8) {
      const { data } = context.getImageData(count * size.width, row * size.height, size.width, size.height);
      let empty = true;
      for (let i = 3; i < data.length && empty; i += 4) empty = data[i] === 0;
      if (empty) break;
      count += 1;
    }
    return count;
  });
}

export async function loadSprite(pet) {
  const image = await download(pet);
  const size = frameSize(image.width);
  return { image, size, frames: countFrames(image, size) };
}

export function createPlayer(canvas, currentMood) {
  const ratio = window.devicePixelRatio || 1;
  canvas.width = canvas.clientWidth * ratio || 120 * ratio;
  canvas.height = canvas.clientHeight * ratio || 130 * ratio;
  const context = canvas.getContext("2d");
  let sprite = null;
  let timer = 0;
  let frame = 0;
  let row = -1;

  function tick() {
    const animation = animationFor(currentMood());
    const target = sprite.frames[animation.row] ? animation.row : 0;
    frame = target === row ? (frame + 1) % (sprite.frames[target] || 1) : 0;
    row = target;
    const { width, height } = sprite.size;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(sprite.image, frame * width, row * height, width, height, 0, 0, canvas.width, canvas.height);
    timer = setTimeout(tick, animation.frameMs);
  }

  return {
    play(next) {
      clearTimeout(timer);
      sprite = next;
      row = -1;
      if (sprite) tick();
    },
  };
}
