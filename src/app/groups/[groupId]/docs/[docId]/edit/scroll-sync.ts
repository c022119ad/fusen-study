"use client";

import { useEffect, type RefObject } from "react";

/*
 * 修正モードで、md の編集欄とプレビューのスクロールを合わせる。
 * プレビューのブロック（段落・見出し・表など）には md の行番号（data-line）が付いているので、
 * 編集欄でいま上端に見えている行を求め、プレビューの同じ行の位置へ動かす（逆向きも同じ）。
 * 行と行のあいだは比例で補うので、図や数式で高さが違っても1行ずつ対応して進む。
 */

type Anchor = { line: number; top: number };

/** 編集欄の各行の上端の位置（折り返しを含めて測るため、同じ見た目の写しを作って測る） */
function measureLines(ta: HTMLTextAreaElement): number[] {
  const cs = getComputedStyle(ta);
  const mirror = document.createElement("div");
  const st = mirror.style;
  st.position = "absolute";
  st.visibility = "hidden";
  st.left = "-99999px";
  st.top = "0";
  st.boxSizing = "border-box";
  st.width = `${ta.clientWidth}px`;
  st.padding = cs.padding;
  st.font = cs.font;
  st.letterSpacing = cs.letterSpacing;
  st.lineHeight = cs.lineHeight;
  st.tabSize = cs.tabSize;
  st.whiteSpace = "pre-wrap";
  st.overflowWrap = "break-word";
  st.wordBreak = cs.wordBreak;
  const lines = ta.value.split("\n");
  const frag = document.createDocumentFragment();
  for (const l of lines) {
    const d = document.createElement("div");
    d.textContent = l || "​";
    frag.appendChild(d);
  }
  mirror.appendChild(frag);
  document.body.appendChild(mirror);
  const tops = [...mirror.children].map((c) => (c as HTMLElement).offsetTop);
  tops.push(mirror.scrollHeight - parseFloat(cs.paddingBottom || "0"));
  mirror.remove();
  return tops; // tops[i] = i+1 行目の上端。最後は本文の下端
}

/** プレビューの目印（行番号と、スクロールの中での上端の位置）。行も位置も増えていく順にそろえる */
function measureAnchors(box: HTMLElement, lineCount: number): Anchor[] {
  const origin = box.getBoundingClientRect().top - box.scrollTop;
  const raw: Anchor[] = [{ line: 1, top: 0 }];
  for (const el of box.querySelectorAll<HTMLElement>("[data-line]")) {
    const line = Number(el.dataset.line);
    if (!line) continue;
    raw.push({ line, top: el.getBoundingClientRect().top - origin });
  }
  raw.sort((a, b) => a.line - b.line || a.top - b.top);
  const out: Anchor[] = [];
  for (const a of raw) {
    const last = out[out.length - 1];
    if (last && (a.line === last.line || a.top < last.top)) continue;
    out.push(a);
  }
  out.push({ line: lineCount + 1, top: box.scrollHeight });
  return out;
}

/** 区切りの列の上で、x の位置を比例で求める */
function interpolate<T>(list: T[], x: number, from: (t: T) => number, to: (t: T) => number) {
  let lo = 0;
  let hi = list.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (from(list[mid]) <= x) lo = mid;
    else hi = mid;
  }
  const a = list[lo];
  const b = list[Math.min(lo + 1, list.length - 1)];
  const span = from(b) - from(a);
  const t = span > 0 ? Math.min(1, Math.max(0, (x - from(a)) / span)) : 0;
  return to(a) + (to(b) - to(a)) * t;
}

const visible = (el: HTMLElement) => el.offsetParent !== null && el.clientHeight > 0;
const atBottom = (el: HTMLElement) => el.scrollTop + el.clientHeight >= el.scrollHeight - 2;

export function useScrollSync(
  editorRef: RefObject<HTMLTextAreaElement | null>,
  previewRef: RefObject<HTMLElement | null>,
  deps: unknown,
) {
  useEffect(() => {
    const ta = editorRef.current;
    const pv = previewRef.current;
    if (!ta || !pv) return;

    let lineTops: number[] | null = null;
    let anchors: Anchor[] | null = null;
    // 最後にユーザーが動かした側。プレビューの描き直しのあとは、こちらに合わせ直す
    let leader: "editor" | "preview" = "editor";
    // こちらで動かしたスクロールのイベントは無視する（動かし合いにならないように）
    const expected = new WeakMap<HTMLElement, number>();

    const ensure = () => {
      lineTops ??= measureLines(ta);
      anchors ??= measureAnchors(pv, lineTops.length - 1);
      return { lineTops, anchors };
    };
    const set = (el: HTMLElement, top: number) => {
      const v = Math.max(0, Math.min(Math.round(top), el.scrollHeight - el.clientHeight));
      if (Math.abs(el.scrollTop - v) < 1) return;
      expected.set(el, v);
      el.scrollTop = v;
    };

    const editorToPreview = () => {
      if (!visible(ta) || !visible(pv)) return;
      if (atBottom(ta) && ta.scrollTop > 0) return set(pv, pv.scrollHeight);
      const { lineTops: lt, anchors: an } = ensure();
      // 上端に見えている行（小数）: 1行目は 1.0
      const idx = lt.map((top, i) => ({ top, line: i + 1 }));
      const line = interpolate(idx, ta.scrollTop, (x) => x.top, (x) => x.line);
      set(pv, interpolate(an, line, (a) => a.line, (a) => a.top));
    };
    const previewToEditor = () => {
      if (!visible(ta) || !visible(pv)) return;
      if (atBottom(pv) && pv.scrollTop > 0) return set(ta, ta.scrollHeight);
      const { lineTops: lt, anchors: an } = ensure();
      const line = interpolate(an, pv.scrollTop, (a) => a.top, (a) => a.line);
      const idx = lt.map((top, i) => ({ top, line: i + 1 }));
      set(ta, interpolate(idx, line, (x) => x.line, (x) => x.top));
    };

    let raf = 0;
    const onScroll = (who: "editor" | "preview") => () => {
      const el = who === "editor" ? ta : pv;
      const exp = expected.get(el);
      if (exp !== undefined) {
        expected.delete(el);
        if (Math.abs(el.scrollTop - exp) < 2) return;
      }
      leader = who;
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (who === "editor") editorToPreview();
        else previewToEditor();
      });
    };
    const onEditor = onScroll("editor");
    const onPreview = onScroll("preview");
    ta.addEventListener("scroll", onEditor, { passive: true });
    pv.addEventListener("scroll", onPreview, { passive: true });

    // 本文・幅・図の読み込みで高さが変わったら測り直し、動かした側に合わせ直す
    const remeasure = () => {
      lineTops = null;
      anchors = null;
      if (leader === "editor") editorToPreview();
      else previewToEditor();
    };
    const ro = new ResizeObserver(remeasure);
    ro.observe(ta);
    ro.observe(pv);
    if (pv.firstElementChild) ro.observe(pv.firstElementChild);
    const onInput = () => {
      lineTops = null;
      anchors = null;
    };
    ta.addEventListener("input", onInput);

    return () => {
      ta.removeEventListener("scroll", onEditor);
      pv.removeEventListener("scroll", onPreview);
      ta.removeEventListener("input", onInput);
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [editorRef, previewRef, deps]);
}
