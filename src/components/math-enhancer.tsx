"use client";

import { useEffect } from "react";

/*
  数式まわりの、ブラウザでだけ動く仕上げ。全ページで1つだけ置く（layout.tsx）。
  1. 数式を選んでコピーすると、表示用の文字の寄せ集めではなく TeX（$x_i^2$ など）がコピーされるようにする
  2. 横にはみ出す長いブロック数式は、続きがある側の端を薄くして、横にスクロールできることを示す
*/
export function MathEnhancer() {
  useEffect(() => {
    // KaTeX の copy-tex 拡張。読み込むと document の copy に登録される（サーバでは読み込まない）
    import("katex/contrib/copy-tex").catch(() => {});

    const mark = (el: Element) => {
      const d = el as HTMLElement;
      // 式番号（\tag）の位置の都合で数 px だけはみ出すことがあるので、4px 以上をはみ出しとみなす
      const extra = d.scrollWidth - d.clientWidth;
      const more = extra >= 4;
      const left = more && d.scrollLeft > 2;
      const right = more && d.scrollLeft < extra - 2;
      const v = left && right ? "both" : left ? "left" : right ? "right" : "";
      if (v) d.dataset.overflow = v;
      else delete d.dataset.overflow;
    };
    let frame = 0;
    const markAll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => document.querySelectorAll(".katex-display").forEach(mark));
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Element && e.target.classList.contains("katex-display")) mark(e.target);
    };
    markAll();
    const ro = new ResizeObserver(markAll);
    ro.observe(document.body);
    // 画面の切り替えや自動反映で本文が差し替わったときも付け直す
    const mo = new MutationObserver(markAll);
    mo.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    document.fonts?.ready.then(markAll);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      mo.disconnect();
      document.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, []);
  return null;
}
