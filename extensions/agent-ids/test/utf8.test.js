import { test } from "node:test";
import assert from "node:assert/strict";
import { utf8Bytes } from "../src/utf8.js";

// The reference reads the bytes with Buffer, which src/ must not use.
const reference = (text) => [...Buffer.from(text, "utf8")];

test("utf8Bytes gives the same bytes as Node for ASCII, Cyrillic, CJK and emoji", () => {
  const texts = [
    "", "a", "foobar", "tab\tline\n", "\u0000", "\u007f",
    "é", "café über", "жук", "Привет, мир", "€ 5", "\u0080߿ࠀ￿",
    "中文", "日本語のテキスト", "한국어", "😀", "a😀bé", "👨‍👩‍👧", "\u{10000}\u{10ffff}",
    "exec /usr/bin/env -i HOME=\"$HOME\" /usr/bin/perl -e 'print \"é\"'",
  ];
  for (const text of texts) assert.deepEqual(utf8Bytes(text), reference(text), JSON.stringify(text));
});

test("utf8Bytes gives a plain array of numbers, not a typed array", () => {
  const bytes = utf8Bytes("aé中😀");
  assert.ok(Array.isArray(bytes));
  assert.deepEqual(bytes, [0x61, 0xc3, 0xa9, 0xe4, 0xb8, 0xad, 0xf0, 0x9f, 0x98, 0x80]);
});

test("a surrogate pair is 4 bytes", () => {
  assert.deepEqual(utf8Bytes("😀"), [0xf0, 0x9f, 0x98, 0x80]);
  assert.equal(utf8Bytes("😀").length, 4);
});

test("a lone surrogate is EF BF BD, as TextEncoder gives it", () => {
  const replacement = [0xef, 0xbf, 0xbd];
  assert.deepEqual(utf8Bytes("\ud800"), replacement, "a lone high surrogate");
  assert.deepEqual(utf8Bytes("\udc00"), replacement, "a lone low surrogate");
  assert.deepEqual(utf8Bytes("x\ud83d"), [0x78, ...replacement], "a high surrogate at the end");
  assert.deepEqual(utf8Bytes("\ud83dx"), [...replacement, 0x78], "a high surrogate before a plain character");
  assert.deepEqual(utf8Bytes("\udc00\ud83d"), [...replacement, ...replacement], "a low surrogate before a high one");
  assert.deepEqual(utf8Bytes("\ud83d😀"), [...replacement, 0xf0, 0x9f, 0x98, 0x80], "a high surrogate before a pair");
  for (const text of ["\ud800", "\udc00x", "x\ud83d", "\ud83d😀", "\udbff\udbff", "\udfff\udfff"]) {
    assert.deepEqual(utf8Bytes(text), reference(text), JSON.stringify(text));
  }
});
