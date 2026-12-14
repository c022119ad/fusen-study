/*
  remark-math の解釈を GitHub に合わせる remark プラグイン（remark-math のあとに入れる）。

  1. GitHub の $`…`$ 記法: 中身の前後のバッククォートを外す
  2. 値段などの $ を数式と取り違えない:
     $…$（1つのドル）は、開きの $ の直後と閉じの $ の直前が空白でなく、閉じの $ の直後が数字でないときだけ数式にする
     （「この本は $5 で、あの本は $10」が数式にならない。GitHub・Pandoc と同じ決まり）
*/

type Node = {
  type: string;
  value?: string;
  children?: Node[];
  position?: { start: { offset?: number }; end: { offset?: number } };
  data?: { hChildren?: { type: string; value?: string }[] };
};

/** 1つのドルの数式として扱ってよいか（中身と、閉じの $ の直後の文字で判定） */
export function isInlineMathDelimited(inner: string, after: string) {
  return inner.length > 0 && !/^\s/.test(inner) && !/\s$/.test(inner) && !/^[0-9]/.test(after);
}

export function remarkMathCompat() {
  return (tree: Node, file: { value?: unknown }) => {
    const src = typeof file.value === "string" ? file.value : String(file.value ?? "");
    const walk = (node: Node) => {
      if (!node.children) return;
      node.children = node.children.map((child) => {
        if (child.type !== "inlineMath") {
          walk(child);
          return child;
        }
        const start = child.position?.start.offset;
        const end = child.position?.end.offset;
        if (start === undefined || end === undefined) return child;
        const raw = src.slice(start, end);

        // GitHub の $`…`$
        const gh = /^\$`([\s\S]*)`\$$/.exec(raw);
        if (gh) {
          child.value = gh[1];
          if (child.data?.hChildren?.[0]) child.data.hChildren[0].value = gh[1];
          return child;
        }
        // $$…$$ が段落の中にあるときはそのまま
        if (raw.startsWith("$$")) return child;
        if (raw.startsWith("$") && raw.endsWith("$") && !isInlineMathDelimited(raw.slice(1, -1), src.charAt(end))) {
          return { type: "text", value: raw };
        }
        return child;
      });
    };
    walk(tree);
  };
}
