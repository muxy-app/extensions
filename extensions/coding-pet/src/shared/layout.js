// The panel is the pet box (140px at scale 1), taller and at least as wide as
// the label while it carries one, or a narrow strip while tucked. "base" is the
// top-left corner of the pet box.
export const SIZE = 140;
export const LABEL = 44;
export const STRIP = 44;
const LABEL_WIDTH = 140;

export const SCALES = [
  { value: 0.6, title: "Small" },
  { value: 0.8, title: "Medium" },
  { value: 1, title: "Default" },
  { value: 1.4, title: "Large" },
  { value: 2, title: "Huge" },
];

export const boxOf = (scale) => Math.round(SIZE * scale);
export const stripOf = (scale) => Math.round(STRIP * scale);

export function sideFor(base, bounds, size = SIZE) {
  return base.x + size / 2 < bounds.width / 2 ? "left" : "right";
}

export function baseOf(frame, bounds, size = SIZE) {
  let x = frame.x + (frame.width - size) / 2;
  if (frame.width < size) x = frame.x <= 1 ? 0 : bounds.width - size;
  return { x, y: frame.y + frame.height - size };
}

export function frameFor(base, bounds, { label = false, side = null, scale = 1 } = {}) {
  const size = boxOf(scale);
  if (side) {
    const width = stripOf(scale);
    return { x: side === "left" ? 0 : bounds.width - width, y: base.y, width, height: size };
  }
  if (!label) return { x: base.x, y: base.y, width: size, height: size };
  const width = Math.max(size, LABEL_WIDTH);
  return { x: base.x - (width - size) / 2, y: base.y - LABEL, width, height: size + LABEL };
}

// Dropping a tucked pet this far from both side edges takes it out of tuck.
export function pulledOut(x, bounds, size) {
  return x > size / 2 && x < bounds.width - size * 1.5;
}
