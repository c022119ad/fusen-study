"use client";

import { useEffect, useRef, useState, type RefObject } from "react";

/*
 * 本文の目次（章・節へジャンプ）。本文の見出し（h1〜h3）から作る。
 * PC（幅の広い画面）は本文の左に固定で出し、今読んでいる節を色で示す。
 * それより狭い画面は左下の「目次」ボタンから開く。
 */

export type TocItem = { id: string; text: string; level: number };

/** 本文の見出しを集める。h1 が1つだけ（資料のタイトル）なら目次には入れない */
export function collectHeadings(root: HTMLElement): TocItem[] {
  const hs = [...root.querySelectorAll<HTMLElement>("h1[id], h2[id], h3[id]")];
  const h1s = hs.filter((h) => h.tagName === "H1");
  const items = hs
    .filter((h) => !(h.tagName === "H1" && h1s.length === 1))
    .map((h) => ({
      id: h.id,
      // 数式は KaTeX の読み上げ用の文字（annotation）を除いて、見た目の文字だけにする
      text: textOf(h),
      level: Number(h.tagName[1]),
    }))
    .filter((i) => i.text);
  const top = Math.min(...items.map((i) => i.level));
  return items.map((i) => ({ ...i, level: i.level - top + 1 }));
}

function textOf(h: HTMLElement) {
  const c = h.cloneNode(true) as HTMLElement;
  c.querySelectorAll(".katex-mathml, .md-figure-missing").forEach((e) => e.remove());
  return (c.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** 今読んでいる見出し（画面の上のほうを過ぎた最後の見出し） */
function useActive(items: TocItem[]) {
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => {
    if (items.length === 0) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      let cur: string | null = items[0].id;
      for (const i of items) {
        const el = document.getElementById(i.id);
        if (el && el.getBoundingClientRect().top < 120) cur = i.id;
        else if (el) break;
      }
      // いちばん下まで読んだら最後の見出し
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) cur = items[items.length - 1].id;
      setActive(cur);
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [items]);
  return active;
}

function jump(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "start" });
  history.replaceState(null, "", `#${encodeURIComponent(id)}`);
}

function TocList({ items, active, onPick }: { items: TocItem[]; active: string | null; onPick?: () => void }) {
  return (
    <ol className="space-y-0.5 text-sm">
      {items.map((i) => (
        <li key={i.id}>
          <a
            href={`#${i.id}`}
            onClick={(e) => {
              e.preventDefault();
              jump(i.id);
              onPick?.();
            }}
            aria-current={active === i.id ? "location" : undefined}
            className={`block border-l-2 py-1 pr-1 leading-snug hover:text-ink ${
              active === i.id ? "border-accent font-semibold text-accent" : "border-transparent text-muted"
            }`}
            style={{ paddingLeft: `${0.5 + (i.level - 1) * 0.85}rem` }}
          >
            {i.text}
          </a>
        </li>
      ))}
    </ol>
  );
}

/** 本文の目次。root の中の見出しから作り、deps が変わったら作り直す */
export function Toc({ root, deps }: { root: RefObject<HTMLElement | null>; deps: unknown }) {
  const [items, setItems] = useState<TocItem[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (root.current) setItems(collectHeadings(root.current));
  }, [root, deps]);
  const active = useActive(items);
  const navRef = useRef<HTMLElement>(null);

  // 目次が長いとき、今の節が目次の見える範囲に入るよう、目次のほうもスクロールする
  useEffect(() => {
    const nav = navRef.current;
    const a = nav?.querySelector<HTMLElement>('[aria-current="location"]');
    if (!nav || !a) return;
    const top = a.getBoundingClientRect().top - nav.getBoundingClientRect().top + nav.scrollTop;
    if (top < nav.scrollTop + 40 || top > nav.scrollTop + nav.clientHeight - 60)
      nav.scrollTo({ top: top - nav.clientHeight / 3 });
  }, [active]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const show = items.length >= 2;
  return (
    <>
      {/* PC: 本文の左の列（見出しが少ないときも列は空けておき、本文の位置をそろえる） */}
      <div className="hidden xl:block">
        {show && (
          <nav ref={navRef} aria-label="目次" className="sticky top-4 max-h-[calc(100dvh-2rem)] overflow-y-auto pr-2 pt-1">
            <p className="mb-2 pl-2 text-xs font-semibold text-muted">目次</p>
            <TocList items={items} active={active} />
          </nav>
        )}
      </div>

      {/* 狭い画面: 左下のボタンから開く */}
      {show && (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="fixed bottom-4 left-4 z-20 rounded-full border border-rule bg-sheet px-4 py-2 text-sm font-semibold shadow-lg xl:hidden"
        aria-expanded={open}
      >
        目次
      </button>
      )}
      {show && open && (
        <div className="fixed inset-0 z-40 bg-black/20 xl:hidden" onClick={() => setOpen(false)}>
          <nav
            aria-label="目次"
            onClick={(e) => e.stopPropagation()}
            className="absolute bottom-0 left-0 top-0 w-[min(20rem,85vw)] overflow-y-auto bg-paper px-4 py-4 shadow-xl"
          >
            <div className="mb-3 flex items-center">
              <p className="font-semibold">目次</p>
              <button type="button" onClick={() => setOpen(false)} className="ml-auto text-sm text-muted">
                閉じる
              </button>
            </div>
            <TocList items={items} active={active} onPick={() => setOpen(false)} />
          </nav>
        </div>
      )}
    </>
  );
}
