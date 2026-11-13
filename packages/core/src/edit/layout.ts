// 位置（layout）のないノードの自動配置（SPEC 2.5、14.1）。
//
// 左から右へ流れる段組みにする。入力のないノードが左、出力ノードが右。
// 同じグラフからは、いつも同じ配置になる（乱数や時刻を使わない）。エディタは、人間がノードを動かすまで
// 位置をファイルに書かないので、開くたびに配置が変わると困るため。

export interface LayoutNode {
  id: string;
  /** 入力につないでいるノード ID。 */
  inputs: readonly string[];
}

export type Position = readonly [number, number];

export interface LayoutOptions {
  /** ノードの大きさ `[幅, 高さ]`。既定は 200×100。 */
  size?: (id: string) => readonly [number, number];
  /** 段と段の間。既定は 60。 */
  columnGap?: number;
  /** 同じ段のノードの間。既定は 60。 */
  rowGap?: number;
}

const DEFAULT_SIZE: readonly [number, number] = [200, 100];

/**
 * 全ノードの位置を返す。fixed にあるノードは、その位置のまま。ないノードは、自動配置の場所。
 * nodes の並び（ファイルに書かれた順）が、同じ段の中の並びの初期値になる。
 */
export function autoLayout(
  nodes: readonly LayoutNode[],
  fixed: Readonly<Record<string, Position>> = {},
  options: LayoutOptions = {},
): Record<string, [number, number]> {
  const sizeOf = options.size ?? (() => DEFAULT_SIZE);
  const columnGap = options.columnGap ?? 60;
  const rowGap = options.rowGap ?? 60;

  const ids = nodes.map((node) => node.id);
  const known = new Set(ids);
  const fileOrder = new Map(ids.map((id, index) => [id, index]));
  const inputs = new Map(nodes.map((node) => [node.id, [...new Set(node.inputs)].filter((id) => known.has(id) && id !== node.id)]));
  const consumers = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const id of ids) for (const source of inputs.get(id)!) consumers.get(source)!.push(id);

  // 段。出力側から数える（使う側のすぐ左に置くと、線が短くなる）。循環は検証でエラーになるが、ここでは止まらないようにだけしておく。
  const fromSink = new Map<string, number>();
  const visiting = new Set<string>();
  const depth = (id: string): number => {
    const cached = fromSink.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let value = 0;
    for (const consumer of consumers.get(id)!) value = Math.max(value, depth(consumer) + 1);
    visiting.delete(id);
    fromSink.set(id, value);
    return value;
  };
  const deepest = Math.max(0, ...ids.map(depth));
  const columns: string[][] = Array.from({ length: deepest + 1 }, () => []);
  for (const id of ids) columns[deepest - depth(id)]!.push(id);

  // 段の中の並び。つながっている相手の並び順の平均でそろえる。右から左、左から右を 2 往復。
  const rowOf = new Map<string, number>();
  const renumber = (): void => {
    for (const column of columns) column.forEach((id, row) => rowOf.set(id, row));
  };
  renumber();
  const sortBy = (column: string[], neighbors: (id: string) => readonly string[]): void => {
    const key = new Map(
      column.map((id) => {
        const rows = neighbors(id).map((other) => rowOf.get(other)!);
        return [id, rows.length === 0 ? rowOf.get(id)! : rows.reduce((sum, row) => sum + row, 0) / rows.length];
      }),
    );
    column.sort((a, b) => key.get(a)! - key.get(b)! || fileOrder.get(a)! - fileOrder.get(b)!);
    column.forEach((id, row) => rowOf.set(id, row));
  };
  for (let round = 0; round < 2; round++) {
    for (let c = columns.length - 2; c >= 0; c--) sortBy(columns[c]!, (id) => consumers.get(id)!);
    for (let c = 1; c < columns.length; c++) sortBy(columns[c]!, (id) => inputs.get(id)!);
  }

  // 座標。段ごとに上から積み、段の高さの中央をそろえる。
  const auto: Record<string, [number, number]> = {};
  const columnWidth = columns.map((column) => Math.max(0, ...column.map((id) => sizeOf(id)[0])));
  const columnHeight = columns.map((column) => column.reduce((sum, id) => sum + sizeOf(id)[1], 0) + rowGap * Math.max(0, column.length - 1));
  const tallest = Math.max(0, ...columnHeight);
  let x = 0;
  columns.forEach((column, c) => {
    let y = Math.round((tallest - columnHeight[c]!) / 2);
    for (const id of column) {
      auto[id] = [x, y];
      y += sizeOf(id)[1] + rowGap;
    }
    x += columnWidth[c]! + columnGap;
  });

  // 返すオブジェクトのキーは、nodes の並び順にする（layout に書いたときに、ノードと同じ順に並ぶ）。
  const inOrder = (positions: Record<string, [number, number]>): Record<string, [number, number]> =>
    Object.fromEntries(ids.map((id) => [id, positions[id]!]));
  const fixedIds = ids.filter((id) => Object.hasOwn(fixed, id));
  if (fixedIds.length === 0) return inOrder(auto);

  // 位置の決まっているノードは、その位置に置く。位置のないノードは、自動配置の場所のまま。
  // 自動配置の全体を、決まっているノードに合わせてずらしたり、重なるノードをよけたりはしない。エディタは、人間が
  // 動かしたノードの位置だけをファイルに書く（SPEC 14.1）。ほかのノードまで動くと、1 つ動かしただけで、動かして
  // いないノードが跳ぶ。重なりは、人間がそこへ置いた結果なので、そのままにする。
  const result: Record<string, [number, number]> = { ...auto };
  for (const id of fixedIds) result[id] = [Math.round(fixed[id]![0]), Math.round(fixed[id]![1])];
  return inOrder(result);
}
