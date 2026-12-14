import katex from "katex";
import { useMemo } from "react";
import { katexOptions } from "@/lib/katex-options";
import { isInlineMathDelimited } from "@/lib/remark-math-compat";

/*
  付箋の引用（exact）の表示。基準テキストでは数式が $...$ / $$...$$ の形で入っているので、
  その部分だけ KaTeX で描画する。引用は小さく表示するので、ブロックの数式もインラインで描く。
  長い引用は文字数で切るが、数式の途中では切らない（数式は1文字ぶんとして数える）。
*/

type Token = { kind: "text"; value: string } | { kind: "math"; tex: string };

const MATH = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let last = 0;
  for (const m of src.matchAll(MATH)) {
    // 本文と同じ決まりで、値段などの $ は数式にしない（remark-math-compat.ts）
    if (m[2] !== undefined && !isInlineMathDelimited(m[2], src.charAt(m.index + m[0].length))) continue;
    if (m.index > last) out.push({ kind: "text", value: src.slice(last, m.index) });
    out.push({ kind: "math", tex: (m[1] ?? m[2]).trim() });
    last = m.index + m[0].length;
  }
  if (last < src.length) out.push({ kind: "text", value: src.slice(last) });
  return out;
}

function truncate(tokens: Token[], max: number): { tokens: Token[]; cut: boolean } {
  const out: Token[] = [];
  let used = 0;
  for (const t of tokens) {
    if (used >= max) return { tokens: out, cut: true };
    if (t.kind === "math") {
      out.push(t);
      used += 1;
    } else if (used + t.value.length > max) {
      out.push({ kind: "text", value: t.value.slice(0, max - used) });
      return { tokens: out, cut: true };
    } else {
      out.push(t);
      used += t.value.length;
    }
  }
  return { tokens: out, cut: false };
}

export function MathText({ text, max }: { text: string; max?: number }) {
  const parts = useMemo(() => {
    const all = tokenize(text);
    const { tokens, cut } = max ? truncate(all, max) : { tokens: all, cut: false };
    return {
      cut,
      nodes: tokens.map((t) =>
        t.kind === "text"
          ? { text: t.value }
          : // KaTeX の出力は文字をエスケープ済み。trust は無効なので \href なども使えない
            { html: katex.renderToString(t.tex, { ...katexOptions(), displayMode: false }) },
      ),
    };
  }, [text, max]);

  return (
    <>
      {parts.nodes.map((n, i) =>
        "text" in n ? (
          <span key={i} className="whitespace-pre-line">
            {n.text}
          </span>
        ) : (
          <span key={i} className="math-quote" dangerouslySetInnerHTML={{ __html: n.html }} />
        ),
      )}
      {parts.cut && "…"}
    </>
  );
}
