import type { KatexOptions } from "katex";

/*
  KaTeX の設定。本文（rehype-katex）と付箋の引用（math-text.tsx）で同じものを使い、表示をそろえる。
*/

/**
 * KaTeX にない LaTeX のコマンドのうち、教材でよく使うもの。
 * - \label{…} は表示しない（KaTeX は式番号の参照を持たないため）
 * - \eqref{…}・\ref{…} はラベル名をそのまま出す（赤いエラーにしない）
 */
const COMPAT_MACROS: Record<string, string> = {
  "\\label": "\\@secondoftwo{#1}{}",
  "\\eqref": "(\\text{#1})",
  "\\ref": "\\text{#1}",
};

/**
 * 1つの資料を表示するたびに新しく作る。
 * globalGroup により、ある式の \newcommand・\def が、同じ資料のあとの式でも使える（LaTeX と同じ）。
 */
export function katexOptions(): KatexOptions {
  return {
    throwOnError: false, // 書き間違いは赤字で元の TeX を出す（ページ全体は止めない）
    strict: "ignore", // 式の中の日本語などを許す
    trust: false, // \href・\includegraphics などは使えなくする
    maxSize: 50, // \rule{100000em} のような巨大な要素を防ぐ（単位 em）
    maxExpand: 1000, // マクロの無限展開を防ぐ
    macros: { ...COMPAT_MACROS },
    globalGroup: true,
  };
}
