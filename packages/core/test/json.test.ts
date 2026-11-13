import { describe, expect, it } from "vitest";
import { parseJson } from "../src/index";

describe("parseJson", () => {
  it("JSON.parse と同じ値を返す", () => {
    const text = `{
      "a": [1, -2.5, 3e2, 1E-2, true, false, null],
      "b": { "c": "x\\n\\"y\\"\\u3042", "d": {} , "e": [] },
      "f": ""
    }`;
    const result = parseJson(text);
    expect(result.issues).toEqual([]);
    expect(result.value).toEqual(JSON.parse(text));
  });

  it("先頭の BOM を読み飛ばす", () => {
    expect(parseJson('﻿{"a": 1}').value).toEqual({ a: 1 });
  });

  it("構文エラーの場所を 行:列 で示す", () => {
    const result = parseJson('{\n  "a": 1\n  "b": 2\n}');
    expect(result.value).toBeUndefined();
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]).toMatchObject({ severity: "error", code: "E_PARSE", path: "3:3" });
  });

  it("末尾のカンマは、閉じ括弧ではなくカンマの場所を示す", () => {
    expect(parseJson('{\n  "a": [1, 2,\n  ]\n}').issues[0]?.path).toBe("2:13");
    expect(parseJson('{\n  "a": 1,\n}').issues[0]?.path).toBe("2:9");
  });

  it.each([
    ["末尾のカンマ（オブジェクト）", '{ "a": 1, }', "末尾のカンマを消す。"],
    ["末尾のカンマ（配列）", "[1, 2, ]", "末尾のカンマを消す。"],
    ["行コメント", '{ // メモ\n "a": 1 }', "comment"],
    ["ブロックコメント", '{ /* メモ */ "a": 1 }', "comment"],
    ["一重引用符", "{ 'a': 1 }", "二重引用符"],
    ["小数点から始まる数値", '{ "a": .5 }', "0.5"],
  ])("%s を名指しする", (_name, text, expected) => {
    const result = parseJson(text);
    expect(result.value).toBeUndefined();
    const issue = result.issues[0]!;
    expect(issue.code).toBe("E_PARSE");
    expect(`${issue.message} ${issue.hint ?? ""}`).toContain(expected);
  });

  it.each([["{"], ['{ "a": '], ['"abc'], ["[1, 2"], ['{ "a": 1 } x'], ["tru"], [""]])("壊れた JSON %j をエラーにする", (text) => {
    const result = parseJson(text);
    expect(result.value).toBeUndefined();
    expect(result.issues[0]?.code).toBe("E_PARSE");
  });

  it("キーの重複をすべて報告し、読み進める", () => {
    const result = parseJson('{ "nodes": { "glow": 1, "ring": 2, "glow": 3, "ring": 4 } }');
    expect(result.value).toEqual({ nodes: { glow: 3, ring: 4 } });
    expect(result.issues.map((issue) => [issue.code, issue.path])).toEqual([
      ["E_PARSE", "nodes.glow"],
      ["E_PARSE", "nodes.ring"],
    ]);
  });

  it("__proto__ というキーをただのプロパティとして持つ", () => {
    const result = parseJson('{ "__proto__": { "x": 1 } }');
    expect(Object.keys(result.value as object)).toEqual(["__proto__"]);
    expect(({} as { x?: number }).x).toBeUndefined();
  });
});
