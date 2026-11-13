// 未知の名前に、編集距離の近い候補を示す（SPEC 10.1）。

function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const substitution = previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1);
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, substitution);
    }
    previous = current;
  }
  return previous[b.length]!;
}

/**
 * name に最も近い候補を返す。候補が 1 つに絞れないとき、十分に近いものがないときは null。
 * 大文字と小文字の違いは無視して比べる。
 *
 * 編集距離で決まらないときは、前方一致を見る（`output.sprite` と `output.spritesheet` のように、
 * 途中までしか書いていない名前は編集距離が大きくなる）。短いほうが 3 文字以上で、候補が 1 つのときだけ返す。
 */
export function suggest(name: string, candidates: Iterable<string>): string | null {
  const list = [...candidates];
  const target = name.toLowerCase();
  const limit = Math.max(2, Math.floor(name.length / 3));
  let best: string | null = null;
  let bestDistance = Infinity;
  let tie = false;
  for (const candidate of list) {
    const d = distance(target, candidate.toLowerCase());
    if (d > limit) continue;
    if (d < bestDistance) {
      best = candidate;
      bestDistance = d;
      tie = false;
    } else if (d === bestDistance) {
      tie = true;
    }
  }
  if (best !== null && !tie) return best;
  const prefixed = list.filter((candidate) => {
    const other = candidate.toLowerCase();
    return Math.min(other.length, target.length) >= 3 && (other.startsWith(target) || target.startsWith(other));
  });
  return prefixed.length === 1 ? prefixed[0]! : null;
}
