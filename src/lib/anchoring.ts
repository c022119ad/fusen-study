/**
 * 付箋の位置づけ（ブラウザ側で動く）。
 *
 * 表示された本文から「基準テキスト」を作り、付箋の位置をその文字オフセットで扱う。
 * - 数式（KaTeX）は1つの塊として扱い、基準テキスト上は TeX のソース（$...$）になる。
 *   数式の途中から選んでも、数式全体を選んだことになる
 * - 段落や見出しなどのブロックの間には改行を1つ入れる
 * - 保存するのは exact（選択文字列）と前後32文字。表示のたびに本文から探して位置を復元する
 */

import DiffMatchPatch from "diff-match-patch";
import { LIMITS } from "./note-types";

type TextSeg = { kind: "text"; start: number; end: number; node: Text };
type AtomSeg = { kind: "atom"; start: number; end: number; el: Element };
type SepSeg = { kind: "sep"; start: number; end: number };
type Seg = TextSeg | AtomSeg | SepSeg;

export type Heading = { offset: number; level: number; text: string };
export type TextModel = { text: string; segs: Seg[]; headings: Heading[] };
export type Span = { start: number; end: number };
/** 位置の復元結果。fuzzy は「本文が変わったので近い文章に付け直した」 */
export type Located = Span & { fuzzy: boolean };

const BLOCK = new Set([
  "ARTICLE", "P", "LI", "UL", "OL", "H1", "H2", "H3", "H4", "H5", "H6", "PRE", "BLOCKQUOTE",
  "TABLE", "THEAD", "TBODY", "TR", "TD", "TH", "DIV", "DETAILS", "SUMMARY", "FIGURE", "HR", "SECTION", "DL", "DT", "DD",
]);

export function buildModel(root: HTMLElement): TextModel {
  let text = "";
  const segs: Seg[] = [];
  const headings: Heading[] = [];
  let lastBlock: Element | null = null;

  const blockOf = (n: Node) => {
    let e = n.parentElement;
    while (e && e !== root && !BLOCK.has(e.tagName)) e = e.parentElement;
    return e;
  };
  const enterBlock = (b: Element | null) => {
    if (b !== lastBlock && text.length > 0 && !text.endsWith("\n")) {
      segs.push({ kind: "sep", start: text.length, end: text.length + 1 });
      text += "\n";
    }
    lastBlock = b;
  };

  const walk = (parent: Node) => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const t = child as Text;
        // ブロックの間の改行だけのテキストは無視する
        if (!t.data || (/^\s*$/.test(t.data) && t.data.includes("\n") && t.parentElement?.tagName !== "CODE")) continue;
        enterBlock(blockOf(t));
        segs.push({ kind: "text", start: text.length, end: text.length + t.data.length, node: t });
        text += t.data;
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as Element;
        if (el.hasAttribute("data-anchor-skip")) continue; // 画像の代わりの枠など
        if (el.classList.contains("katex")) {
          const tex = el.querySelector("annotation")?.textContent ?? el.textContent ?? "";
          const src = el.closest(".katex-display") ? `$$${tex}$$` : `$${tex}$`;
          enterBlock(blockOf(el));
          segs.push({ kind: "atom", start: text.length, end: text.length + src.length, el });
          text += src;
          continue;
        }
        const h = /^H([1-3])$/.exec(el.tagName);
        if (h) {
          enterBlock(el);
          headings.push({ offset: text.length, level: Number(h[1]), text: (el.textContent ?? "").trim() });
        }
        walk(el);
      }
    }
  };
  walk(root);
  return { text, segs, headings };
}

const content = (m: TextModel) => m.segs.filter((s): s is TextSeg | AtomSeg => s.kind !== "sep");

/** DOM上の位置（選択の端など）を基準テキストのオフセットにする */
export function pointToOffset(m: TextModel, node: Node, offset: number, side: "start" | "end"): number {
  const host = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element);
  const katex = host?.closest(".katex");
  if (katex) {
    const atom = m.segs.find((s) => s.kind === "atom" && s.el === katex);
    if (atom) return side === "start" ? atom.start : atom.end;
  }
  if (node.nodeType === Node.TEXT_NODE) {
    const seg = m.segs.find((s) => s.kind === "text" && s.node === node);
    if (seg) return seg.start + Math.min(offset, seg.end - seg.start);
  }
  // 要素の境界や無視したテキストの中：その位置より後ろで最初の文字
  const point = document.createRange();
  point.setStart(node, offset);
  for (const seg of content(m)) {
    const target = seg.kind === "text" ? seg.node : seg.el;
    if (point.comparePoint(target, 0) >= 0) return seg.start;
  }
  return m.text.length;
}

/** 選択範囲を基準テキストの範囲にする。前後の空白は除く */
export function rangeToSpan(m: TextModel, r: Range): Span | null {
  let start = pointToOffset(m, r.startContainer, r.startOffset, "start");
  let end = pointToOffset(m, r.endContainer, r.endOffset, "end");
  while (start < end && /\s/.test(m.text[start])) start++;
  while (end > start && /\s/.test(m.text[end - 1])) end--;
  return end > start ? { start, end } : null;
}

/** 基準テキストの範囲を DOM の Range に戻す */
export function spanToRange(m: TextModel, span: Span): Range | null {
  const segs = content(m);
  const first = segs.find((s) => s.end > span.start);
  const last = [...segs].reverse().find((s) => s.start < span.end);
  if (!first || !last) return null;
  const r = document.createRange();
  if (first.kind === "text") r.setStart(first.node, Math.max(0, span.start - first.start));
  else r.setStartBefore(first.el);
  if (last.kind === "text") r.setEnd(last.node, Math.min(last.end - last.start, span.end - last.start));
  else r.setEndAfter(last.el);
  return r;
}

/**
 * ハイライト用に範囲を分ける。文章は Range、数式は要素ごと。
 * 数式は部品が上下に重なって組まれているため、文字単位で塗ると背景が隣の文字に被る。
 * 数式は要素単位で（CSS で文字の後ろに）塗る。
 */
export function spanPieces(m: TextModel, span: Span): { ranges: Range[]; atoms: Element[] } {
  const ranges: Range[] = [];
  const atoms: Element[] = [];
  let run: { start: number; end: number } | null = null;
  const flush = () => {
    if (run) {
      const r = spanToRange(m, run);
      if (r && !r.collapsed) ranges.push(r);
      run = null;
    }
  };
  for (const seg of m.segs) {
    if (seg.end <= span.start || seg.start >= span.end) continue;
    if (seg.kind === "atom") {
      flush();
      atoms.push(seg.el);
    } else if (seg.kind === "text") {
      const s = Math.max(seg.start, span.start);
      const e = Math.min(seg.end, span.end);
      run = run ? { start: run.start, end: e } : { start: s, end: e };
    }
  }
  flush();
  return { ranges, atoms };
}

/** 付箋として保存する情報（選択文字列と前後の文脈、見出しの階層） */
export function describeSpan(m: TextModel, span: Span) {
  return {
    exact: m.text.slice(span.start, span.end),
    prefix: m.text.slice(Math.max(0, span.start - LIMITS.context), span.start),
    suffix: m.text.slice(span.end, span.end + LIMITS.context),
    headingPath: headingPathAt(m, span.start),
  };
}

export function headingPathAt(m: TextModel, offset: number): string[] {
  const stack: Heading[] = [];
  for (const h of m.headings) {
    if (h.offset > offset) break;
    while (stack.length && stack[stack.length - 1].level >= h.level) stack.pop();
    stack.push(h);
  }
  return stack.map((h) => h.text);
}

/**
 * 保存された exact / prefix / suffix から、いまの本文上の位置を探す。
 * 1. 同じ文字列があれば、前後の文脈が最も合うものを選ぶ
 * 2. なければ、あいまい検索で「少し書き換わった同じ文章」を探す（fuzzy）
 * どちらも見つからなければ null（位置不明）
 */
export function locate(m: TextModel, q: { exact: string; prefix: string; suffix: string }): Located | null {
  if (!q.exact) return null;
  let best: Span | null = null;
  let bestScore = -1;
  for (let i = m.text.indexOf(q.exact); i !== -1; i = m.text.indexOf(q.exact, i + 1)) {
    const end = i + q.exact.length;
    const before = m.text.slice(Math.max(0, i - q.prefix.length), i);
    const after = m.text.slice(end, end + q.suffix.length);
    const score = commonSuffix(before, q.prefix) + commonPrefix(after, q.suffix);
    if (score > bestScore) {
      best = { start: i, end };
      bestScore = score;
    }
  }
  if (best) return { ...best, fuzzy: false };
  const approx = fuzzyLocate(m.text, q);
  return approx ? { ...approx, fuzzy: true } : null;
}

/** あいまい検索で付け直すときの基準。これより似ていなければ位置不明にする */
const MIN_SIMILARITY = 0.7;
const MIN_FUZZY_LENGTH = 4;
const CHUNK = 32; // diff-match-patch の近似検索が扱える長さの上限

let dmpInstance: DiffMatchPatch | null = null;
function dmp() {
  if (!dmpInstance) {
    dmpInstance = new DiffMatchPatch();
    dmpInstance.Match_Threshold = 0.35; // 小さいほど厳しい
    dmpInstance.Diff_Timeout = 0.2;
  }
  return dmpInstance;
}

/** 0〜1 の似ている度合い（1 - 編集距離 / 長い方の長さ） */
function similarity(a: string, b: string) {
  const d = dmp();
  const diffs = d.diff_main(a, b);
  return 1 - d.diff_levenshtein(diffs) / Math.max(a.length, b.length, 1);
}

/** 本文の中で pattern に近い位置を探す（どこにあってもよい） */
function approxIndex(text: string, pattern: string) {
  if (!pattern || pattern.length > CHUNK) return -1;
  const d = dmp();
  d.Match_Distance = Math.max(1000, text.length); // 位置ではなく似ている度合いで選ぶ
  return d.match_main(text, pattern, 0);
}

function fuzzyLocate(text: string, q: { exact: string; prefix: string; suffix: string }): Span | null {
  const exact = q.exact;
  if (exact.length < MIN_FUZZY_LENGTH) return null;
  const head = exact.slice(0, CHUNK);
  const tail = exact.slice(-CHUNK);
  const candidates: Span[] = [];

  // 選択範囲の頭と終わりをそれぞれ探し、その間を候補にする
  const s = approxIndex(text, head);
  const e = approxIndex(text, tail);
  if (s !== -1 && e !== -1 && e + tail.length > s) candidates.push({ start: s, end: e + tail.length });
  if (s !== -1) candidates.push({ start: s, end: Math.min(text.length, s + exact.length) });
  if (e !== -1) candidates.push({ start: Math.max(0, e + tail.length - exact.length), end: e + tail.length });

  // 文の中身が書き換わっても前後が残っていれば、前後の文脈で挟む
  const pre = q.prefix.slice(-16);
  const suf = q.suffix.slice(0, 16);
  if (pre.length >= 8 && suf.length >= 8) {
    const p = text.indexOf(pre);
    if (p !== -1) {
      const from = p + pre.length;
      const t = text.indexOf(suf, from);
      if (t !== -1 && t - from <= exact.length * 2 + 20) candidates.push({ start: from, end: t });
    }
  }

  let best: Span | null = null;
  let bestSim = MIN_SIMILARITY;
  for (const c of candidates) {
    const len = c.end - c.start;
    if (len <= 0 || len > exact.length * 2 + 20 || len < exact.length / 2) continue;
    const sim = similarity(text.slice(c.start, c.end), exact);
    if (sim >= bestSim) {
      best = c;
      bestSim = sim;
    }
  }
  if (!best) return null;
  // 両端を数文字ずつ動かして、いちばん合う範囲に合わせる。
  // 中身の似ている度合いに加え、前後の文脈（prefix / suffix）がつながるかも見る
  const ctxLen = q.prefix.length + q.suffix.length || 1;
  const score = (st: number, en: number) => {
    const sim = similarity(text.slice(st, en), exact);
    const ctx =
      commonSuffix(text.slice(Math.max(0, st - q.prefix.length), st), q.prefix) +
      commonPrefix(text.slice(en, en + q.suffix.length), q.suffix);
    return { sim, total: sim + (0.5 * ctx) / ctxLen };
  };
  const slack = Math.min(6, Math.max(2, Math.round(exact.length * 0.15)));
  let refined = best;
  let bestTotal = score(best.start, best.end).total;
  for (let ds = -slack; ds <= slack; ds++) {
    for (let de = -slack; de <= slack; de++) {
      const st = best.start + ds;
      const en = best.end + de;
      if (st < 0 || en > text.length || en - st < MIN_FUZZY_LENGTH) continue;
      const r = score(st, en);
      // 最初の候補が基準を満たしていれば、文脈がよりつながる範囲を少し低い基準でも採る
      if (r.sim >= MIN_SIMILARITY - 0.1 && r.total > bestTotal) {
        bestTotal = r.total;
        refined = { start: st, end: en };
      }
    }
  }
  // 範囲の両端の空白・改行は含めない
  let { start, end } = refined;
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  return end > start ? { start, end } : null;
}

function commonPrefix(a: string, b: string) {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}
function commonSuffix(a: string, b: string) {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

/** 画面上の座標にある文字のオフセット（クリックしたハイライトを調べる用） */
export function offsetAtPoint(m: TextModel, x: number, y: number): number | null {
  type CaretDoc = Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const d = document as CaretDoc;
  if (d.caretPositionFromPoint) {
    const p = d.caretPositionFromPoint(x, y);
    return p ? pointToOffset(m, p.offsetNode, p.offset, "start") : null;
  }
  if (d.caretRangeFromPoint) {
    const r = d.caretRangeFromPoint(x, y);
    return r ? pointToOffset(m, r.startContainer, r.startOffset, "start") : null;
  }
  return null;
}
