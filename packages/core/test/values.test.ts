import { describe, expect, it } from "vitest";
import { EASE_NAMES, ease, evalExpr, frameTime, gradientLut, parseColor, premultiply, suggest, type ValueExpr } from "../src/index";

describe("parseColor", () => {
  it("4 通りの書き方を読む", () => {
    expect(parseColor("#fff")).toEqual([1, 1, 1, 1]);
    expect(parseColor("#f008")).toEqual([1, 0, 0, 0x88 / 255]);
    expect(parseColor("#ffb347")).toEqual([1, 0xb3 / 255, 0x47 / 255, 1]);
    expect(parseColor("#00000000")).toEqual([0, 0, 0, 0]);
    expect(parseColor("#FFB347")).toEqual(parseColor("#ffb347"));
  });

  it.each(["ffb347", "#ff", "#fffff", "#gggggg", "red", ""])("%j は読めない", (text) => {
    expect(parseColor(text)).toBeNull();
  });

  it("プリマルチプライドにする", () => {
    expect(premultiply([1, 0.5, 0.2, 0.5])).toEqual([0.5, 0.25, 0.1, 0.5]);
  });
});

describe("ease", () => {
  const OVERSHOOT = new Set(["inBack", "outBack", "outElastic", "spring"]);

  it.each(EASE_NAMES)("%s は 0 で 0、1 で 1 を返し、有限値を保つ", (name) => {
    expect(ease(name, 0)).toBe(0);
    expect(ease(name, 1)).toBe(1);
    for (let i = 0; i <= 100; i++) {
      const value = ease(name, i / 100);
      expect(Number.isFinite(value)).toBe(true);
      if (!OVERSHOOT.has(name)) {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
      }
    }
  });

  it("inBack / outBack / outElastic は意図通りはみ出し、outBounce は 0〜1 内で弾む", () => {
    expect(ease("inBack", 0.35)).toBeLessThan(0);
    expect(ease("outBack", 0.65)).toBeGreaterThan(1);
    // outElastic は u=0.15 付近で 1 を超えて弾み、u=0.25 付近で 1 を下回って振動する。
    expect(ease("outElastic", 0.15)).toBeGreaterThan(1.3);
    expect(ease("outElastic", 0.25)).toBeLessThan(1);
    // outBounce は 1 回目の着地後に跳ね返るため単調増加ではない。
    expect(ease("outBounce", 0.4)).toBeGreaterThan(ease("outBounce", 0.55));
    expect(ease("outBounce", 0.55)).toBeLessThan(ease("outBounce", 0.72));
  });

  it("はみ出すイージングでも、色（RGBA 4 要素）の補間は 0〜1 に収まる", () => {
    const expr: ValueExpr = { kind: "tween", from: [0, 0, 0, 0], to: [1, 0.5, 0.2, 1], start: 0, end: 1, ease: "outElastic" };
    const color = evalExpr(expr, 0.15) as readonly number[];
    for (const c of color) {
      expect(c).toBeGreaterThanOrEqual(0);
      expect(c).toBeLessThanOrEqual(1);
    }
    // 数値はそのままはみ出す。
    const num: ValueExpr = { kind: "tween", from: 0, to: 1, start: 0, end: 1, ease: "outElastic" };
    expect(evalExpr(num, 0.15) as number).toBeGreaterThan(1.3);
  });

  it("代表的な値", () => {
    expect(ease("inQuad", 0.5)).toBeCloseTo(0.25);
    expect(ease("outQuad", 0.5)).toBeCloseTo(0.75);
    expect(ease("inOutQuad", 0.25)).toBeCloseTo(0.125);
    expect(ease("outCubic", 0.5)).toBeCloseTo(0.875);
    expect(ease("inOutCubic", 0.5)).toBeCloseTo(0.5);
    expect(ease("inExpo", 0.5)).toBeCloseTo(2 ** -5);
    expect(ease("outExpo", 0.5)).toBeCloseTo(1 - 2 ** -5);
  });

  it("step は区間の終わりで切り替わる", () => {
    expect(ease("step", 0.999)).toBe(0);
    expect(ease("step", 1)).toBe(1);
  });

  it("Wave 12: spring と 4 点 cubic-bezier が決定的かつ端点を満たす", () => {
    expect(ease("spring", 0)).toBe(0);
    expect(ease("spring", 1)).toBe(1);
    expect(ease("spring", 0.35)).toBeGreaterThan(1);
    // CSS ease-out-quint 相当のカスタムベジェ [0.22, 1, 0.36, 1]。
    const fastOut = [0.22, 1, 0.36, 1] as const;
    expect(ease(fastOut, 0)).toBe(0);
    expect(ease(fastOut, 1)).toBe(1);
    expect(ease(fastOut, 0.25)).toBeGreaterThan(0.65);
    expect(ease(fastOut, 0.5)).toBeGreaterThan(0.9);
    // 線形ベジェ [0, 0, 1, 1] は linear と一致。
    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      expect(ease([0, 0, 1, 1], u)).toBeCloseTo(u, 4);
    }
    // オーバーシュートするカスタムベジェ（y2 > 1）。
    expect(ease([0.34, 1.56, 0.64, 1], 0.5)).toBeGreaterThan(1);
  });
});

describe("frameTime（SPEC 4 章）", () => {
  it("フレームが 1 枚なら 0", () => {
    expect(frameTime(0, 1, false)).toBe(0);
    expect(frameTime(0, 1, true)).toBe(0);
  });

  it("loop: false は最終フレームで 1 になる", () => {
    expect([0, 1, 2, 3, 4].map((i) => frameTime(i, 5, false))).toEqual([0, 0.25, 0.5, 0.75, 1]);
  });

  it("loop: true は最終フレームの次が先頭につながる", () => {
    expect([0, 1, 2, 3].map((i) => frameTime(i, 4, true))).toEqual([0, 0.25, 0.5, 0.75]);
  });
});

describe("evalExpr", () => {
  it("定数はそのまま", () => {
    expect(evalExpr({ kind: "const", value: 0.3 }, 0.7)).toBe(0.3);
  });

  it("tween は start〜end で補間し、外では端の値を保つ", () => {
    const expr: ValueExpr = { kind: "tween", from: 1, to: 0, start: 0.5, end: 1, ease: "linear" };
    expect(evalExpr(expr, 0)).toBe(1);
    expect(evalExpr(expr, 0.5)).toBe(1);
    expect(evalExpr(expr, 0.75)).toBeCloseTo(0.5);
    expect(evalExpr(expr, 1)).toBe(0);
  });

  it("tween は ease を使う", () => {
    const expr: ValueExpr = { kind: "tween", from: 0, to: 10, start: 0, end: 1, ease: "outCubic" };
    expect(evalExpr(expr, 0.5)).toBeCloseTo(8.75);
  });

  it("vec2 と color は成分ごとに補間する", () => {
    const expr: ValueExpr = { kind: "tween", from: [0, 1], to: [1, 0], start: 0, end: 1, ease: "linear" };
    expect(evalExpr(expr, 0.25)).toEqual([0.25, 0.75]);
  });

  it("keys は区間ごとに補間し、両端の外では端の値を保つ", () => {
    const expr: ValueExpr = { kind: "keys", keys: [[0.2, 0], [0.4, 1], [0.8, 0]], ease: "linear" };
    expect(evalExpr(expr, 0)).toBe(0);
    expect(evalExpr(expr, 0.3)).toBeCloseTo(0.5);
    expect(evalExpr(expr, 0.4)).toBe(1);
    expect(evalExpr(expr, 0.6)).toBeCloseTo(0.5);
    expect(evalExpr(expr, 1)).toBe(0);
  });

  it("keys の ease は各区間に適用する", () => {
    const expr: ValueExpr = { kind: "keys", keys: [[0, 0], [0.5, 1], [1, 0]], ease: "inQuad" };
    expect(evalExpr(expr, 0.25)).toBeCloseTo(0.25);
    expect(evalExpr(expr, 0.75)).toBeCloseTo(0.75);
  });

  it("同じ時刻のキーが続くと、そこで値が跳ぶ", () => {
    const expr: ValueExpr = { kind: "keys", keys: [[0, 0], [0.5, 1], [0.5, 5], [1, 6]], ease: "linear" };
    expect(evalExpr(expr, 0.49)).toBeCloseTo(0.98);
    expect(evalExpr(expr, 0.5)).toBe(5);
    expect(evalExpr(expr, 0.75)).toBeCloseTo(5.5);
  });
});

describe("gradientLut", () => {
  it("等間隔の停止点を補間する", () => {
    const lut = gradientLut({ stops: [{ pos: 0, color: [0, 0, 0, 0] }, { pos: 1, color: [1, 0.5, 0, 1] }] }, 5);
    expect([...lut.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
    expect([...lut.subarray(8, 12)]).toEqual([0.5, 0.25, 0, 0.5]);
    expect([...lut.subarray(16, 20)]).toEqual([1, 0.5, 0, 1]);
  });

  it("最初の停止点より前と、最後より後は端の色", () => {
    const lut = gradientLut({ stops: [{ pos: 0.5, color: [1, 0, 0, 1] }, { pos: 0.75, color: [0, 0, 1, 1] }] }, 5);
    expect([...lut.subarray(0, 4)]).toEqual([1, 0, 0, 1]);
    expect([...lut.subarray(4, 8)]).toEqual([1, 0, 0, 1]);
    expect([...lut.subarray(16, 20)]).toEqual([0, 0, 1, 1]);
  });

  it("同じ位置の停止点が続くと、そこが段差になる", () => {
    const lut = gradientLut({ stops: [{ pos: 0, color: [0, 0, 0, 1] }, { pos: 0.5, color: [0, 0, 0, 1] }, { pos: 0.5, color: [1, 1, 1, 1] }, { pos: 1, color: [1, 1, 1, 1] }] }, 5);
    expect(lut[4]).toBe(0);
    expect(lut[8]).toBe(1);
    expect(lut[12]).toBe(1);
  });
});

describe("suggest", () => {
  it("編集距離の近い候補を返す", () => {
    expect(suggest("radius", ["in", "radiusPx", "strength"])).toBe("radiusPx");
    expect(suggest("shape.circel", ["shape.circle", "shape.ring"])).toBe("shape.circle");
    expect(suggest("Color", ["color", "power"])).toBe("color");
  });

  it("途中までしか書いていない名前は、前方一致で候補を返す", () => {
    expect(suggest("output.sprite", ["shape.circle", "output.spritesheet"])).toBe("output.spritesheet");
    // 2 文字の候補（in）に前方一致しても、候補にしない。
    expect(suggest("intensity", ["in", "radiusPx", "strength"])).toBeNull();
    // 前方一致が 2 つあれば絞れない。
    expect(suggest("color", ["color.ramp", "color.opacity"])).toBeNull();
  });

  it("近いものがない、または 1 つに絞れないときは null", () => {
    expect(suggest("zzz", ["radiusPx", "strength"])).toBeNull();
    expect(suggest("ab", ["ac", "ad"])).toBeNull();
  });
});
