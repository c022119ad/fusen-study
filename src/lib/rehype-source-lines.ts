/** 行番号を付けるブロック要素（修正モードで、md とプレビューのスクロールを合わせる目印） */
const BLOCKS = new Set([
  "p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "pre", "blockquote", "table", "tr", "hr", "img", "dt", "dd", "details",
]);

type Node = {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  position?: { start?: { line?: number } };
  children?: Node[];
};

/**
 * md の何行目から作られた要素かを data-line に書く（修正モードのプレビュー用）。
 * 閲覧画面では使わない（本文の DOM を変えない）。
 */
export function rehypeSourceLines() {
  return (tree: Node) => {
    const walk = (node: Node) => {
      const line = node.position?.start?.line;
      if (node.type === "element" && line && BLOCKS.has(node.tagName ?? ""))
        node.properties = { ...node.properties, dataLine: line };
      node.children?.forEach(walk);
    };
    walk(tree);
  };
}
