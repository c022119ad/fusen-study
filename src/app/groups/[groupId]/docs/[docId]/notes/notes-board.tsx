"use client";

import Link from "next/link";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { KIND_STYLE, LiveDot, NoteCard } from "@/components/doc-reader";
import { useLiveRefresh } from "@/components/use-live-refresh";
import { MarkdownView } from "@/components/markdown";
import { MathText } from "@/components/math-text";
import { buildModel, locate, type Located, type TextModel } from "@/lib/anchoring";
import { NOTE_KINDS, type NoteKind, type NoteView } from "@/lib/note-types";

type Role = "owner" | "editor" | "member";
type StatusFilter = "open" | "done" | "all";
type Placed = { note: NoteView; span: Located };
/** 範囲が重なる付箋をまとめたもの */
type Cluster = { start: number; end: number; items: Placed[] };
type Section = { key: string; title: string; level: number; start: number; children: Section[]; clusters: Cluster[] };

const isDone = (n: NoteView) => n.type !== "note" && n.status === "done";

/**
 * 付箋一覧（勉強会の進行表）。
 * 本文を画面に出さずにレンダリングして付箋の位置を復元し、見出しの節ごとに振り分ける。
 */
export function NotesBoard({
  documentId,
  groupName,
  groupHref,
  docHref,
  title,
  content,
  notes,
  role,
}: {
  documentId: string;
  groupName: string;
  groupHref: string;
  docHref: string;
  title: string;
  content: string;
  notes: NoteView[];
  role: Role;
}) {
  const live = useLiveRefresh(documentId);
  const hiddenRef = useRef<HTMLDivElement>(null);
  const [model, setModel] = useState<TextModel | null>(null);
  const [kinds, setKinds] = useState<NoteKind[]>(["question", "fix", "note", "homework"]);
  const [status, setStatus] = useState<StatusFilter>("open");
  const [author, setAuthor] = useState("");
  const [sort, setSort] = useState<"doc" | "count">("doc");
  const [folded, setFolded] = useState<Record<string, boolean>>({});

  useLayoutEffect(() => {
    if (hiddenRef.current) setModel(buildModel(hiddenRef.current));
  }, [content]);

  const authors = useMemo(() => [...new Set(notes.map((n) => n.authorName))].sort((a, b) => a.localeCompare(b, "ja")), [notes]);

  const visible = useMemo(
    () =>
      notes.filter(
        (n) =>
          kinds.includes(n.type) &&
          (status === "all" || (status === "done" ? isDone(n) : !isDone(n))) &&
          (!author || n.authorName === author),
      ),
    [notes, kinds, status, author],
  );

  const { tree, lost, total } = useMemo(() => {
    if (!model) return { tree: [] as Section[], lost: [] as NoteView[], total: 0 };
    // 見出しから節の木を作る（見出しより前の部分は「はじめ」）
    const root: Section = { key: "root", title: "", level: 0, start: 0, children: [], clusters: [] };
    const intro: Section = { key: "intro", title: "（最初の見出しより前）", level: 1, start: 0, children: [], clusters: [] };
    const flat: Section[] = [intro];
    const stack: Section[] = [root];
    model.headings.forEach((h, i) => {
      const sec: Section = { key: `h${i}`, title: h.text, level: h.level, start: h.offset, children: [], clusters: [] };
      while (stack.length > 1 && stack[stack.length - 1].level >= h.level) stack.pop();
      stack[stack.length - 1].children.push(sec);
      stack.push(sec);
      flat.push(sec);
    });
    // 付箋を、開始位置を含む最も深い節へ
    const placed: Placed[] = [];
    const lostNotes: NoteView[] = [];
    for (const n of visible) {
      const span = locate(model, n);
      if (span) placed.push({ note: n, span });
      else lostNotes.push(n);
    }
    placed.sort((a, b) => a.span.start - b.span.start || a.span.end - b.span.end);
    for (const p of placed) {
      let target = intro;
      for (const sec of flat) if (sec !== intro && sec.start <= p.span.start) target = sec;
      const last = target.clusters[target.clusters.length - 1];
      if (last && p.span.start < last.end) {
        last.items.push(p);
        last.end = Math.max(last.end, p.span.end);
      } else {
        target.clusters.push({ start: p.span.start, end: p.span.end, items: [p] });
      }
    }
    const top = intro.clusters.length ? [intro, ...root.children] : root.children;
    return { tree: top, lost: lostNotes, total: placed.length + lostNotes.length };
  }, [model, visible]);

  const count = (s: Section): number => s.clusters.reduce((a, c) => a + c.items.length, 0) + s.children.reduce((a, c) => a + count(c), 0);
  const countBy = (s: Section, t: NoteKind): number =>
    s.clusters.reduce((a, c) => a + c.items.filter((p) => p.note.type === t).length, 0) + s.children.reduce((a, c) => a + countBy(c, t), 0);
  const ordered = (list: Section[]) => (sort === "count" ? [...list].sort((a, b) => count(b) - count(a)) : list);

  function renderSection(s: Section, depth: number) {
    const n = count(s);
    const isFolded = folded[s.key] ?? n === 0;
    const Heading = depth === 0 ? "h2" : "h3";
    return (
      <section key={s.key} className={depth === 0 ? "border-t border-rule first:border-t-0" : ""}>
        <Heading className="m-0">
          <button
            onClick={() => setFolded((f) => ({ ...f, [s.key]: !isFolded }))}
            aria-expanded={!isFolded}
            className={`flex w-full items-center gap-2 py-2 text-left hover:text-accent ${depth === 0 ? "text-base font-bold" : "text-sm font-semibold"}`}
            style={{ paddingLeft: depth * 20 }}
          >
            <span aria-hidden className={`inline-block w-3 text-muted transition-transform ${isFolded ? "" : "rotate-90"}`}>›</span>
            <span className={`min-w-0 flex-1 truncate ${n === 0 ? "text-muted" : ""}`}>{s.title}</span>
            <span className="flex shrink-0 gap-1">
              {n === 0 ? (
                <span className="text-xs font-normal text-muted">0件</span>
              ) : (
                NOTE_KINDS.map((k) => {
                  const c = countBy(s, k.type);
                  return c ? (
                    <span key={k.type} className={`rounded px-1.5 py-0.5 text-xs font-semibold ${KIND_STYLE[k.type].card} ${KIND_STYLE[k.type].text}`}>
                      {k.label}
                      {c}
                    </span>
                  ) : null;
                })
              )}
            </span>
          </button>
        </Heading>
        {!isFolded && (
          <div className="pb-2">
            {s.clusters.map((c) => (
              <ClusterCard key={`${c.start}-${c.items[0].note.id}`} cluster={c} model={model!} role={role} docHref={docHref} indent={(depth + 1) * 20} />
            ))}
            {ordered(s.children).map((c) => renderSection(c, depth + 1))}
          </div>
        )}
      </section>
    );
  }

  return (
    <main className="mx-auto w-full max-w-4xl px-5 py-10">
      {/* 位置の計算用。画面には出さない */}
      <div ref={hiddenRef} hidden aria-hidden>
        <MarkdownView content={content} />
      </div>

      <Link href={groupHref} className="text-sm text-muted hover:text-ink">
        ← {groupName}
      </Link>
      <div className="mb-6 mt-1 flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-2xl font-bold leading-snug">
          付箋一覧 <span className="text-base font-normal text-muted">{title}</span>
        </h1>
        <Link href={`${docHref}?view=all`} className="rounded-md border border-rule bg-sheet px-3 py-1.5 text-sm hover:border-muted">
          本文を開く
        </Link>
      </div>

      {/* 絞り込み */}
      <div className="mb-6 flex flex-wrap items-center gap-x-5 gap-y-3 rounded-md border border-rule bg-sheet px-4 py-3 text-sm">
        <div className="flex items-center gap-1" role="group" aria-label="種類">
          {NOTE_KINDS.map((k) => {
            const on = kinds.includes(k.type);
            return (
              <button
                key={k.type}
                aria-pressed={on}
                onClick={() => setKinds((ks) => (on ? ks.filter((x) => x !== k.type) : [...ks, k.type]))}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold ${on ? `${KIND_STYLE[k.type].card} ${KIND_STYLE[k.type].text}` : "text-muted line-through"}`}
              >
                {k.label}
              </button>
            );
          })}
        </div>
        <label className="flex items-center gap-1.5">
          <span className="text-muted">状態</span>
          <select value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)} className="rounded border border-rule bg-paper px-1.5 py-1">
            <option value="open">未解決（補足を含む）</option>
            <option value="done">解決済み・反映済み</option>
            <option value="all">すべて</option>
          </select>
        </label>
        <label className="flex items-center gap-1.5">
          <span className="text-muted">投稿者</span>
          <select value={author} onChange={(e) => setAuthor(e.target.value)} className="rounded border border-rule bg-paper px-1.5 py-1">
            <option value="">全員</option>
            {authors.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1.5">
          <span className="text-muted">並び</span>
          <select value={sort} onChange={(e) => setSort(e.target.value as "doc" | "count")} className="rounded border border-rule bg-paper px-1.5 py-1">
            <option value="doc">本文の順</option>
            <option value="count">付箋の多い節から</option>
          </select>
        </label>
        <span className="ml-auto flex items-center gap-3 text-muted">
          <LiveDot live={live} />
          {total}件
        </span>
      </div>

      {!model ? (
        <p className="text-muted">読み込み中…</p>
      ) : total === 0 ? (
        <p className="border-y border-rule py-10 text-center text-muted">条件に合う付箋はありません</p>
      ) : (
        <div>
          {ordered(tree).map((s) => renderSection(s, 0))}
          {lost.length > 0 && (
            <section className="border-t border-rule pt-2">
              <h2 className="py-2 text-base font-bold">位置不明 {lost.length}件</h2>
              <p className="mb-2 text-xs text-muted">mdが修正され、元の文章が見つからなくなった付箋です。</p>
              <div className="space-y-3">
                {lost.map((n) => (
                  <NoteCard key={n.id} note={n} role={role} active={false} />
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </main>
  );
}

/** 範囲が重なる付箋をまとめたカード。引用は1つだけ出し、その下に各付箋を並べる */
function ClusterCard({ cluster, model, role, docHref, indent }: { cluster: Cluster; model: TextModel; role: Role; docHref: string; indent: number }) {
  const { before, after } = context(model, cluster.start, cluster.end, 30);
  const exact = model.text.slice(cluster.start, cluster.end);
  const people = new Set(cluster.items.map((p) => p.note.authorName)).size;
  return (
    <div className="mb-4 rounded-md border border-rule bg-sheet p-3" style={{ marginLeft: indent }}>
      <blockquote className="mb-3 border-l-2 border-ink/20 pl-3 text-sm leading-relaxed text-muted">
        「<MathText text={before} />
        <mark className="rounded-sm bg-question-bg/70 px-0.5 font-semibold text-ink">
          <MathText text={exact} max={160} />
        </mark>
        <MathText text={after} />」
        {cluster.items.length > 1 && (
          <span className="ml-2 whitespace-nowrap rounded bg-accent-soft px-1.5 py-0.5 text-xs font-semibold text-accent">
            {people > 1 ? `${people}人が付箋` : `付箋${cluster.items.length}件`}
          </span>
        )}
      </blockquote>
      <div className="space-y-2">
        {cluster.items.map((p) => (
          <NoteCard
            key={p.note.id}
            note={p.note}
            role={role}
            active={false}
            hideQuote={cluster.items.length > 1 || p.note.exact === exact}
            approx={p.span.fuzzy}
            viewHref={`${docHref}?view=all#note-${p.note.id}`}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * 引用の前後の文脈。同じ段落の中だけを使い（見出しや前の段落は含めない）、
 * 数式の途中では切らない。
 */
function context(m: TextModel, start: number, end: number, width: number) {
  const atomAt = (off: number) => m.segs.find((g) => g.kind === "atom" && g.start < off && off < g.end);
  let from = Math.max(0, start - width);
  const nlBefore = m.text.lastIndexOf("\n", start - 1);
  if (nlBefore >= from) from = nlBefore + 1;
  const a = atomAt(from);
  if (a) from = a.end;
  let to = Math.min(m.text.length, end + width);
  const nlAfter = m.text.indexOf("\n", end);
  if (nlAfter !== -1 && nlAfter < to) to = nlAfter;
  const b = atomAt(to);
  if (b) to = b.start;
  return {
    before: (from > 0 && m.text[from - 1] !== "\n" ? "…" : "") + m.text.slice(from, start),
    after: m.text.slice(end, to) + (to < m.text.length && m.text[to] !== "\n" ? "…" : ""),
  };
}
