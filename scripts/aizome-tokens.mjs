// デザインシステム Aizome の tokens.json から、CSS 変数を作る。
//
// エディタの色、余白、角丸などの値は、tokens.json のとおりに使う（SPEC 14.1）。値を手で転記すると食い違うので、
// ビルドのたびに tokens.json から作る。ダークを既定にし、`data-theme="light"` でライトに切り替わる。

/** `{sumi-50}` の形の参照を `var(--sumi-50)` にする。 */
function reference(value) {
  return value.replace(/\{([a-z0-9-]+)\}/g, "var(--$1)");
}

/**
 * @param {string} json tokens.json の内容。
 * @returns {string} CSS。
 */
export function tokensToCss(json) {
  const tokens = JSON.parse(json);
  const shared = [];
  const themed = { light: [], dark: [] };
  const add = (name, value) => {
    if (typeof value === "string") {
      shared.push(`  --${name}: ${reference(value)};`);
    } else {
      for (const theme of Object.keys(themed)) themed[theme].push(`  --${name}: ${reference(value[theme])};`);
    }
  };

  for (const token of tokens.color.tokens) add(token.name, token.value);
  add("font-sans", tokens.type.families.sans);
  add("font-mono", tokens.type.families.mono);
  for (const group of ["spacing", "radius", "shadow", "size", "zIndex"]) {
    for (const token of tokens[group].tokens) add(token.name, token.value);
  }

  return [
    `/* ${tokens.name} の tokens.json から作ったもの（scripts/aizome-tokens.mjs）。手で直さない。 */`,
    `:root {\n${shared.join("\n")}\n}`,
    `:root,\n[data-theme="dark"] {\n${themed.dark.join("\n")}\n  color-scheme: dark;\n}`,
    `[data-theme="light"] {\n${themed.light.join("\n")}\n  color-scheme: light;\n}`,
    "",
  ].join("\n\n");
}
