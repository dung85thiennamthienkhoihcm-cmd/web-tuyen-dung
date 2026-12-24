import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { NotUnderstood, understand } from "./chat.ts";

const { onScreen, cases } = JSON.parse(readFileSync(new URL("./chat.cases.json", import.meta.url), "utf8")) as { onScreen: string[]; cases: [string, Record<string, unknown>[]][] };
const low = (c: Record<string, unknown>) => (typeof c.where === "string" ? { ...c, where: c.where.toLowerCase() } : c);

test(`hiểu đúng ${cases.length} câu giống bản máy tính`, () => {
  for (const [sentence, expected] of cases) {
    if (expected[0].do === "unsupported") { assert.throws(() => understand(sentence, onScreen, 4, false), NotUnderstood, sentence); continue; }
    const got = understand(sentence, onScreen, 4, false).map(({ where, ...c }) => (["undo", "redo", "export", "preview"].includes(c.do) ? c : { ...c, where }));
    assert.deepEqual(got.map(low), expected.map(low), sentence);
  }
});
