// What a card's text holds: `#tags`, a due date, and the spans left to show.

const TAG = /^#([\p{L}\p{N}_\-/]+)/u;
const DATE = String.raw`(\d{4}-\d{2}-\d{2})`;
const DUE = [new RegExp(`^📅 *${DATE}`, "u"), new RegExp(`^@\\{${DATE}\\}`), new RegExp(`^due:${DATE}`, "i")];

/** Whether `value` is a `YYYY-MM-DD` day that exists. */
export function is_date(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(2000, month - 1, day));
  date.setUTCFullYear(year);
  return month >= 1 && month <= 12 && date.getUTCDate() === day && date.getUTCMonth() === month - 1;
}

/** A tag or due date token at the start of `rest`, or null. */
function token(rest) {
  const tag = TAG.exec(rest);
  // `#123` is an issue reference, not a tag.
  if (tag) return /[^\p{N}]/u.test(tag[1]) ? { length: tag[0].length, tag: tag[1] } : null;
  for (const pattern of DUE) {
    const match = pattern.exec(rest);
    if (match && is_date(match[1])) return { length: match[0].length, due: match[1] };
  }
  return null;
}

/** The code span or link opening at `at`, or null. */
function inline(text, at) {
  const rest = text.slice(at);
  if (rest[0] === "`") {
    const run = /^`+/.exec(rest)[0];
    const close = new RegExp(`(?<!\`)${run}(?!\`)`).exec(rest.slice(run.length));
    // An unmatched run is literal as a whole.
    if (!close) return { length: run.length, span: null };
    let code = rest.slice(run.length, run.length + close.index);
    if (code.length > 1 && code.startsWith(" ") && code.endsWith(" ") && code.trim()) code = code.slice(1, -1);
    return { length: run.length * 2 + close.index, span: { type: "code", text: code } };
  }
  const link = /^\[([^[\]]*)\]\(\s*([^\s)]+)[^)]*\)/.exec(rest);
  return link ? { length: link[0].length, span: { type: "link", text: link[1].replace(/\*\*|__/g, ""), url: link[2] } } : null;
}

/** Walks `text`, handing each inline span, token and other character to `on`. */
function scan(text, on) {
  let at = 0;
  while (at < text.length) {
    const found = text[at] === "`" || text[at] === "[" ? inline(text, at) : null;
    if (found) {
      on.inline(found.span, text.slice(at, at + found.length));
      at += found.length;
      continue;
    }
    const word = at === 0 || /\s/.test(text[at - 1]) ? token(text.slice(at)) : null;
    if (word) {
      on.token(word, text.slice(at, at + word.length));
      at += word.length;
      continue;
    }
    const char = String.fromCodePoint(text.codePointAt(at));
    on.char(char);
    at += char.length;
  }
}

export function read_meta(text) {
  const tags = [];
  const spans = [];
  let due = null;
  let plain = "";
  const flush = () => {
    const value = plain.replace(/\*\*|__/g, "").replace(/\s+/g, " ");
    if (value) spans.push({ type: "text", text: value });
    plain = "";
  };
  scan(text, {
    inline: (span, raw) => {
      if (!span) return void (plain += raw);
      flush();
      spans.push(span);
    },
    token: (word) => {
      if (word.tag && !tags.includes(word.tag)) tags.push(word.tag);
      if (word.due) due ??= word.due;
    },
    char: (char) => (plain += char),
  });
  flush();
  if (spans[0]?.type === "text") spans[0].text = spans[0].text.trimStart();
  const last = spans.at(-1);
  if (last?.type === "text") last.text = last.text.trimEnd();
  return { tags, due, spans: spans.filter((span) => span.type !== "text" || span.text) };
}

/**
 * `text` with its tags and/or due date replaced, everything else kept. Leave a
 * field undefined to keep it; `due: null` removes the date.
 */
export function replace_meta(text, { tags, due }) {
  if (tags === undefined && due === undefined) return text;
  let out = "";
  const keep = (raw) => (out += raw);
  scan(text, {
    inline: (_, raw) => keep(raw),
    token: (word, raw) => {
      if ((word.tag && tags === undefined) || (word.due && due === undefined)) keep(raw);
      // The blank before a removed token goes with it.
      else out = out.replace(/[ \t]+$/, "");
    },
    char: keep,
  });
  const added = [...(tags ?? []).map((tag) => `#${tag}`), ...(due ? [`due:${due}`] : [])];
  return [out.trim(), ...added].filter(Boolean).join(" ");
}

/**
 * Whether a card matches a filter: every word does, a `#tag` word as the prefix
 * of one of its tags, any other as part of its text or notes.
 */
export function matches(card, query) {
  const haystack = [card.text, ...card.body.map((line) => line.text)].join("\n").toLowerCase();
  let tags = null;
  return query
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => {
      if (!/^#.*[^\d#]/.test(word)) return haystack.includes(word.toLowerCase());
      tags ??= read_meta(card.text).tags.map((tag) => tag.toLowerCase());
      return tags.some((tag) => tag.startsWith(word.slice(1).toLowerCase()));
    });
}
