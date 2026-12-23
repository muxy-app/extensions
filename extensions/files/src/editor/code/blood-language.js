// A streaming mode for Blood (https://github.com/anomalyco/blood). Files are
// colored by the tree-sitter grammar; this covers indentation and comment
// toggling, Markdown code blocks, and files when tree-sitter is turned off.

import { LanguageSupport, StreamLanguage } from "@codemirror/language";

const words = (text) => new Set(text.split(" "));

const KEYWORDS = words(
  "namespace struct enum const test prop trait impl type service shareable extern default layer bundle linear dyn " +
    "requires ensures needs fails where let mut move view is in from catch provide defer errdefer fn pub priv " +
    "if else match loop while for continue return break try assert fail",
);
const SCALARS = words("bool str u8 u16 u32 u64 i8 i16 i32 i64 f16 f32 f64");

// These are ordinary names unless what follows makes them a block.
const BLOCK_WORD = /^(?:scope(?=\s*(?:\{|\(\s*max_concurrency\s*=))|with_timeout(?=\s*\()|(?:fork|all|race_ok|race)(?=\s*\{))/;

const NAME = /^[A-Za-z_]\w*/;
const ESCAPE = /^\\(?:["'\\nrt0]|x[\da-fA-F]{2}|u\{\+?[\da-fA-F]+\})/;
const CHAR = /^'(?:\\(?:["'\\nrt0]|x[\da-fA-F]{2}|u\{\+?[\da-fA-F]+\})|[^\\'])'/;
const NUMBER =
  /^(?:0[xX][\da-fA-F_]+?|0[oO][0-7_]+|0[bB][01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?)(?:[ui](?:8|16|32|64)|f(?:32|64))?(?!\w)/;
const OPERATOR = /^[-+*/%&|^!~=<>?]+/;

const CLOSERS = { ")": "(", "]": "[", "}": "{" };

function read_string(stream, state) {
  const string = state.string;
  if (string.raw) {
    const end = stream.string.indexOf(string.close, stream.pos);
    if (end === -1) {
      stream.skipToEnd();
    } else {
      stream.pos = end + string.close.length;
      state.string = null;
    }
    return "string";
  }
  // A block string ends only at quotes that start a line.
  const closes = string.block ? stream.string.slice(0, stream.pos).trim() === "" : true;
  if (string.block && closes) stream.eatSpace();
  if (closes && stream.match(string.close)) {
    state.string = null;
    return "string";
  }
  if (stream.match(ESCAPE)) return "escape";
  if (string.interpolates) {
    if (stream.match("$$")) return "escape";
    if (stream.match("${")) {
      state.open.push({ bracket: "{", indent: stream.indentation(), string });
      state.string = null;
      return "punctuation";
    }
    if (stream.match(/^\$[A-Za-z_]\w*/)) return "variableName.constant";
  }
  if (!stream.match(/^[^"\\$]+/)) stream.next();
  return "string";
}

function open_string(stream, state) {
  const raw = stream.match(/^r(#*)"/);
  if (raw) {
    state.string = { raw: true, close: `"${raw[1]}` };
    return read_string(stream, state);
  }
  if (stream.match(/^"""(?=\s*$)/)) {
    state.string = { block: true, interpolates: true, close: '"""' };
    return "string";
  }
  if (stream.match(/^[bc]"/)) {
    state.string = { close: '"' };
    return "string";
  }
  if (stream.match('"')) {
    state.string = { interpolates: true, close: '"' };
    return "string";
  }
  return null;
}

function read_name(stream, state) {
  if (stream.match(/^r#[A-Za-z_]\w*/)) return "variableName";
  const member = state.member;
  if (!member && stream.match(BLOCK_WORD)) return "keyword";
  const match = stream.match(NAME);
  if (!match) return null;
  const name = match[0];
  const defines = state.defines;
  state.defines = false;
  if (/^[A-Z]/.test(name)) return name === "Self" ? "self" : "typeName";
  if (!member && !defines) {
    if (KEYWORDS.has(name)) {
      state.defines = name === "fn";
      return "keyword";
    }
    if (name === "true" || name === "false") return "bool";
    if (name === "self") return "self";
    if (SCALARS.has(name) || (/^(?:simd|buf)$/.test(name) && stream.match(/^\s*</, false))) return "typeName";
  }
  if (stream.match(/^\s*\(/, false)) return "variableName.function";
  return member ? "propertyName" : "variableName";
}

function read_token(stream, state) {
  if (state.string) return read_string(stream, state);
  if (stream.eatSpace()) return null;
  if (stream.match("///")) {
    stream.skipToEnd();
    return "docComment";
  }
  if (stream.match("//") || (state.start && stream.match("#!"))) {
    stream.skipToEnd();
    return "lineComment";
  }

  const string = open_string(stream, state);
  if (string) return string;
  if (stream.match(CHAR)) return "character";
  if (stream.match(/^@#?[A-Za-z_][\w.]*/)) return "attributeName";
  if (stream.match(NUMBER)) return "number";
  const name = read_name(stream, state);
  if (name) return name;

  if (stream.match(/^\.{2,3}=?/)) return "operator";
  if (stream.eat(".")) {
    state.member = true;
    return "punctuation";
  }
  const bracket = stream.eat(/[()[\]{}]/);
  if (bracket) {
    if (!CLOSERS[bracket]) {
      state.open.push({ bracket, indent: stream.indentation() });
    } else if (state.open.at(-1)?.bracket === CLOSERS[bracket]) {
      // Closing `${` goes back to the string around it.
      state.string = state.open.pop().string ?? null;
    }
    return "punctuation";
  }
  if (stream.match(OPERATOR)) return "operator";
  stream.next();
  return "punctuation";
}

export const bloodLanguage = StreamLanguage.define({
  name: "blood",
  startState: () => ({ start: true, string: null, open: [], member: false, defines: false }),
  copyState: (state) => ({ ...state, open: state.open.slice() }),
  token(stream, state) {
    const after_dot = state.member;
    const token = read_token(stream, state);
    state.start = false;
    if (after_dot) state.member = false;
    return token;
  },
  indent(state, textAfter, context) {
    if (state.string) return null;
    const open = state.open.at(-1);
    if (!open) return 0;
    return CLOSERS[textAfter[0]] === open.bracket ? open.indent : open.indent + context.unit;
  },
  languageData: {
    commentTokens: { line: "//" },
    closeBrackets: { brackets: ["(", "[", "{", '"'] },
    indentOnInput: /^\s*[)\]}]$/,
  },
});

export const blood = () => new LanguageSupport(bloodLanguage);
