"use client";

import { Toc } from "./toc";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import {
  createNoteAction,
  createReplyAction,
  setNoteStatusAction,
  setNoteTypeAction,
  trashNoteAction,
  trashReplyAction,
  updateNoteAction,
  updateReplyAction,
} from "@/app/note-actions";
import {
  buildModel,
  describeSpan,
  locate,
  offsetAtPoint,
  rangeToSpan,
  spanPieces,
  spanToRange,
  type Located,
  type Span,
  type TextModel,
} from "@/lib/anchoring";
import { MathText } from "./math-text";
import { useLiveRefresh } from "./use-live-refresh";
import {
  LIMITS,
  NOTE_KINDS,
  resolveWithReplyLabel,
  kindLabel,
  statusActionLabel,
  statusLabel,
  type NoteKind,
  type NoteState,
  type NoteView,
  type ReplyView,
} from "@/lib/note-types";

type Role = "owner" | "editor" | "member";
type Draft = { span: Span; type: NoteKind; exact: string; prefix: string; suffix: string; headingPath: string[] };

export const KIND_STYLE: Record<NoteKind, { card: string; text: string; dot: string }> = {
  question: { card: "bg-question-bg", text: "text-question", dot: "bg-question" },
  fix: { card: "bg-fix-bg", text: "text-fix", dot: "bg-fix" },
  note: { card: "bg-note-bg", text: "text-note", dot: "bg-note" },
  homework: { card: "bg-homework-bg", text: "text-homework", dot: "bg-homework" },
};

/* ------------------------------------------------------------------ */
/* ハイライト（CSS Custom Highlight API。本文のDOMは書き換えない）          */
/* ------------------------------------------------------------------ */

const HL = [
  "note-done",
  "note-note",
  "note-homework",
  "note-fix",
  "note-question",
  "note-draft",
  "note-overlap",
  "note-overlap2",
  "note-active",
] as const;
type HlName = (typeof HL)[number];

function paint(groups: Record<HlName, Range[]>) {
  if (typeof CSS === "undefined" || !("highlights" in CSS) || typeof Highlight === "undefined") return;
  HL.forEach((name, priority) => {
    const h = new Highlight(...groups[name]);
    h.priority = priority;
    CSS.highlights.set(name, h);
  });
}
function clearPaint() {
  if (typeof CSS !== "undefined" && "highlights" in CSS) HL.forEach((n) => CSS.highlights.delete(n));
}

/*
  数式は部品（添え字、Σ の上下など）を上下にずらして重ねて組まれているので、文字単位で塗ると
  背景が隣の文字に被り、はみ出した添え字は塗れない。数式は部品全体の外枠を計算し、
  その四角を本文の後ろに敷く。
*/
type AtomKind = "done" | "note" | "homework" | "fix" | "question" | "draft";
const ATOM_RANK: AtomKind[] = ["done", "note", "homework", "fix", "question", "draft"];
type MathBox = { key: number; top: number; left: number; width: number; height: number; kind: AtomKind; active: boolean };

/** 付箋の範囲が2枚・3枚以上重なっている区間（重なりを濃く見せるため） */
function overlapSpans(spans: Span[]) {
  const ev: [number, number][] = [];
  for (const s of spans) if (s.end > s.start) ev.push([s.start, 1], [s.end, -1]);
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const two: Span[] = [];
  const three: Span[] = [];
  let depth = 0;
  let prev = 0;
  for (const [pos, d] of ev) {
    if (pos > prev && depth >= 2) (depth >= 3 ? three : two).push({ start: prev, end: pos });
    depth += d;
    prev = pos;
  }
  return { two, three };
}

/**
 * 数式の外枠。数式が行をまたいで折り返すときは、行ごとに四角を分ける。
 * 1. 数式の各かたまり（.base）が実際に表示されている行の位置を取る
 * 2. 添え字や Σ の上下などの部品を、いちばん近い行に振り分けて外枠を広げる
 */
function mathBounds(el: Element): DOMRect[] {
  type Box = { t: number; l: number; b: number; r: number };
  const lines: Box[] = [];
  const bases = [...el.querySelectorAll(".katex-html > .base")];
  for (const base of bases.length ? bases : [el]) {
    for (const f of base.getClientRects()) {
      if (f.width === 0 || f.height === 0) continue;
      const same = lines.find((x) => Math.min(x.b, f.bottom) - Math.max(x.t, f.top) > Math.min(x.b - x.t, f.height) / 2);
      if (same) {
        same.t = Math.min(same.t, f.top); same.b = Math.max(same.b, f.bottom);
        same.l = Math.min(same.l, f.left); same.r = Math.max(same.r, f.right);
      } else {
        lines.push({ t: f.top, l: f.left, b: f.bottom, r: f.right });
      }
    }
  }
  if (lines.length === 0) return [];
  const base = lines.map((x) => ({ ...x }));
  el.querySelectorAll(".katex-html span").forEach((sp) => {
    if (sp.childElementCount > 0 || !sp.textContent) return;
    const x = sp.getBoundingClientRect();
    if (x.width === 0 || x.height === 0) return;
    const cy = (x.top + x.bottom) / 2;
    const dist = (b: Box) => (cy < b.t ? b.t - cy : cy > b.b ? cy - b.b : 0);
    let k = 0;
    base.forEach((b, i) => dist(b) < dist(base[k]) && (k = i));
    const line = lines[k];
    line.t = Math.min(line.t, x.top); line.b = Math.max(line.b, x.bottom);
    line.l = Math.min(line.l, x.left); line.r = Math.max(line.r, x.right);
  });
  return lines.map((x) => new DOMRect(x.l, x.t, x.r - x.l, x.b - x.t));
}

/* ------------------------------------------------------------------ */

export function DocReader({
  children,
  documentId,
  versionNo,
  notes,
  role,
  mode,
  baseHref,
  header,
}: {
  baseHref: string;
  header?: ReactNode;
  children: ReactNode;
  documentId: string;
  versionNo: number;
  notes: NoteView[];
  role: Role;
  mode: "me" | "all";
}) {
  const router = useRouter();
  const live = useLiveRefresh(documentId);
  const articleRef = useRef<HTMLDivElement>(null);
  const modelRef = useRef<TextModel | null>(null);
  const [spans, setSpans] = useState<Record<string, Located | null>>({});
  const [activeIds, setActiveIds] = useState<string[]>([]);
  const [toolbar, setToolbar] = useState<{ x: number; y: number; span: Span } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false); // スマホの下から出るパネル
  const [panelOpen, setPanelOpenState] = useState(true); // PCの右側のパネル
  useEffect(() => {
    try {
      if (localStorage.getItem("notes-panel") === "closed") setPanelOpenState(false);
    } catch {}
  }, []);
  const setPanelOpen = useCallback((open: boolean) => {
    setPanelOpenState(open);
    try {
      localStorage.setItem("notes-panel", open ? "open" : "closed");
    } catch {}
  }, []);

  // 付箋一覧のグループ（未解決・解決済み・位置不明）ごとの開閉
  const [folded, setFolded] = useState<Record<GroupKey, boolean>>({ open: false, done: false, lost: false });
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("notes-groups") ?? "{}");
      setFolded((f) => ({ ...f, ...saved }));
    } catch {}
  }, []);
  const setGroupFolded = useCallback((key: GroupKey, value: boolean) => {
    setFolded((f) => {
      const next = { ...f, [key]: value };
      try {
        localStorage.setItem("notes-groups", JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  // 本文から基準テキストを作り、付箋の位置を復元する
  useLayoutEffect(() => {
    if (!articleRef.current) return;
    const m = buildModel(articleRef.current);
    modelRef.current = m;
    setSpans(Object.fromEntries(notes.map((n) => [n.id, locate(m, n)])));
  }, [notes, children]);

  // ハイライトを塗る。文章は Highlight API、数式は後ろに四角を敷く
  const [mathBoxes, setMathBoxes] = useState<MathBox[]>([]);
  const layerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const m = modelRef.current;
    const root = articleRef.current;
    if (!m || !root) return;
    const groups = Object.fromEntries(HL.map((n) => [n, [] as Range[]])) as Record<HlName, Range[]>;
    // 数式は、重なった付箋の種類ごとに半透明の四角を重ねる（色が混ざる）
    const atoms = new Map<Element, { kinds: Set<AtomKind>; active: boolean }>();
    const addAtom = (el: Element, kind: AtomKind, active: boolean) => {
      const cur = atoms.get(el) ?? { kinds: new Set<AtomKind>(), active: false };
      cur.kinds.add(kind);
      cur.active ||= active;
      atoms.set(el, cur);
    };
    const shown: Span[] = [];
    for (const n of notes) {
      const s = spans[n.id];
      if (!s) continue;
      const kind = n.status === "done" && n.type !== "note" ? "done" : n.type;
      const active = activeIds.includes(n.id);
      const pieces = spanPieces(m, s);
      shown.push(s);
      groups[`note-${kind}` as HlName].push(...pieces.ranges);
      if (active) groups["note-active"].push(...pieces.ranges.map((r) => r.cloneRange()));
      pieces.atoms.forEach((el) => addAtom(el, kind, active));
    }
    if (draft) {
      const pieces = spanPieces(m, draft.span);
      groups["note-draft"].push(...pieces.ranges);
      pieces.atoms.forEach((el) => addAtom(el, "draft", false));
    }
    const { two, three } = overlapSpans(shown);
    for (const sp of two) groups["note-overlap"].push(...spanPieces(m, sp).ranges);
    for (const sp of three) groups["note-overlap2"].push(...spanPieces(m, sp).ranges);
    paint(groups);

    // 数式の四角の位置を計算する（幅が変わったら計算し直す）
    const measure = () => {
      const origin = layerRef.current?.getBoundingClientRect();
      if (!origin) return;
      const boxes: MathBox[] = [];
      let key = 0;
      atoms.forEach((v, el) => {
        const kinds = ATOM_RANK.filter((k) => v.kinds.has(k));
        for (const b of mathBounds(el)) {
          kinds.forEach((kind, i) =>
            boxes.push({
              key: key++,
              top: b.top - origin.top,
              left: b.left - origin.left,
              width: b.width,
              height: b.height,
              kind,
              // 下線は一番上の四角にだけ付ける
              active: v.active && i === kinds.length - 1,
            }),
          );
        }
      });
      setMathBoxes(boxes);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    document.fonts?.ready.then(measure);
    // 長いブロック数式を横にスクロールしたら、数式の四角も一緒に動かす
    let frame = 0;
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Element) || !e.target.classList.contains("katex-display")) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame);
      document.removeEventListener("scroll", onScroll, { capture: true });
      clearPaint();
    };
  }, [notes, spans, activeIds, draft]);

  // テキストを選ぶと3色のボタンを出す
  useEffect(() => {
    const update = () => {
      const sel = document.getSelection();
      const root = articleRef.current;
      const m = modelRef.current;
      if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !root || !m) return setToolbar(null);
      const r = sel.getRangeAt(0);
      if (!root.contains(r.commonAncestorContainer)) return setToolbar(null);
      const span = rangeToSpan(m, r);
      if (!span) return setToolbar(null);
      const rects = r.getClientRects();
      const last = rects.length ? rects[rects.length - 1] : r.getBoundingClientRect();
      setToolbar({ x: last.right, y: last.bottom, span });
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setToolbar(null);
    document.addEventListener("selectionchange", update);
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("selectionchange", update);
      window.removeEventListener("scroll", update);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  function startDraft(type: NoteKind) {
    const m = modelRef.current;
    if (!m || !toolbar) return;
    setDraft({ span: toolbar.span, type, ...describeSpan(m, toolbar.span) });
    setToolbar(null);
    setActiveIds([]);
    document.getSelection()?.removeAllRanges();
    setSheetOpen(true);
    setPanelOpen(true);
  }

  // ハイライトをクリックすると、その箇所の付箋をパネルに出す
  function onArticleClick(e: React.MouseEvent) {
    const sel = document.getSelection();
    if (sel && !sel.isCollapsed) return;
    if ((e.target as Element).closest("a")) return;
    const m = modelRef.current;
    if (!m) return;
    const off = offsetAtPoint(m, e.clientX, e.clientY);
    if (off == null) return;
    const hit = notes.filter((n) => {
      const s = spans[n.id];
      if (!s || off < s.start || off > s.end) return false;
      const r = spanToRange(m, s);
      return !!r && [...r.getClientRects()].some(
        (b) => e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom,
      );
    });
    setActiveIds(hit.map((n) => n.id));
    if (hit.length) {
      setSheetOpen(true);
      setPanelOpen(true);
      if (hit.some((n) => !isDone(n)) && folded.open) setGroupFolded("open", false);
      if (hit.some(isDone) && folded.done) setGroupFolded("done", false);
      requestAnimationFrame(() =>
        document.getElementById(`note-${hit[0].id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }),
      );
    }
  }

  // パネルの付箋をクリックすると本文の該当箇所へ
  const jumpTo = useCallback(
    (id: string) => {
      setActiveIds([id]);
      const m = modelRef.current;
      const s = spans[id];
      const r = m && s && spanToRange(m, s);
      if (!r) return;
      const rect = r.getBoundingClientRect();
      window.scrollTo({ top: window.scrollY + rect.top - 120, behavior: "smooth" });
    },
    [spans],
  );

  // 付箋一覧などから #note-<id> 付きで開かれたら、その付箋の箇所へ移動する
  const jumpedFromHash = useRef(false);
  useEffect(() => {
    if (jumpedFromHash.current || typeof window === "undefined") return;
    const id = decodeURIComponent(window.location.hash.replace(/^#note-/, ""));
    if (!id || id === window.location.hash || !(id in spans)) return;
    jumpedFromHash.current = true;
    const n = notes.find((x) => x.id === id);
    if (!n) return;
    setPanelOpen(true);
    setSheetOpen(true);
    if (isDone(n)) setGroupFolded("done", false);
    else setGroupFolded("open", false);
    requestAnimationFrame(() => {
      jumpTo(id);
      document.getElementById(`note-${id}`)?.scrollIntoView({ block: "nearest" });
    });
  }, [spans, notes, jumpTo, setPanelOpen, setGroupFolded]);

  const ordered = useMemo(() => {
    const placed = notes.filter((n) => spans[n.id]).sort((a, b) => spans[a.id]!.start - spans[b.id]!.start);
    const unplaced = notes.filter((n) => spans[n.id] === null);
    return {
      open: placed.filter((n) => !isDone(n)),
      // 反映済みの修正は、直した結果として元の文章がなくなるのが普通なので「解決済み」に入れる
      done: [...placed.filter(isDone), ...unplaced.filter(isDone)],
      lost: unplaced.filter((n) => !isDone(n)),
    };
  }, [notes, spans]);

  const counts = useMemo(
    () => ({
      question: notes.filter((n) => n.type === "question").length,
      fix: notes.filter((n) => n.type === "fix").length,
      note: notes.filter((n) => n.type === "note").length,
      homework: notes.filter((n) => n.type === "homework").length,
    }),
    [notes],
  );

  const tooLong = toolbar ? toolbar.span.end - toolbar.span.start > LIMITS.exact : false;

  return (
    <div
      className={
        panelOpen
          ? "lg:grid lg:grid-cols-[minmax(0,42rem)_22rem] lg:justify-center lg:gap-12 xl:grid-cols-[13rem_minmax(0,42rem)_22rem] xl:gap-10"
          : "lg:mx-auto lg:max-w-[42rem] xl:grid xl:max-w-none xl:grid-cols-[13rem_minmax(0,42rem)_13rem] xl:justify-center xl:gap-10"
      }
    >
      {/* 目次（PC は左の列、狭い画面は左下のボタン） */}
      <Toc root={articleRef} deps={children} />
      <div className="relative isolate min-w-0">
        {header}
        {/* 数式のハイライト。本文の後ろに敷くので文字に被らない */}
        <div ref={layerRef} aria-hidden className="pointer-events-none absolute inset-0 -z-10">
          {mathBoxes.map((b) => (
            <span
              key={b.key}
              className={`math-hl math-hl-${b.kind} ${b.active ? "math-hl-active" : ""}`}
              style={{ top: b.top - 3, left: b.left - 4, width: b.width + 8, height: b.height + 6 }}
            />
          ))}
        </div>
        <div ref={articleRef} onClick={onArticleClick}>
          {children}
        </div>
      </div>

      {/* 選択時のボタン */}
      {toolbar && (
        <div
          role="toolbar"
          aria-label="付箋を貼る"
          className="fixed z-40 flex gap-1 rounded-lg border border-rule bg-sheet p-1 shadow-lg"
          style={{
            top: Math.min(toolbar.y + 8, window.innerHeight - 56),
            left: Math.max(8, Math.min(toolbar.x - 160, window.innerWidth - 330)),
          }}
          onMouseDown={(e) => e.preventDefault()}
        >
          {tooLong ? (
            <span className="px-2 py-1 text-sm text-fix">選択範囲が長すぎます（{LIMITS.exact}文字まで）</span>
          ) : (
            NOTE_KINDS.map((k) => (
              <button
                key={k.type}
                onClick={() => startDraft(k.type)}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-semibold ${KIND_STYLE[k.type].card} ${KIND_STYLE[k.type].text}`}
              >
                <span aria-hidden className={`h-2 w-2 rounded-full ${KIND_STYLE[k.type].dot}`} />
                {k.label}
              </button>
            ))
          )}
        </div>
      )}

      {/* PC: 畳んだときに右端に出るタブ。押すと付箋パネルを開く */}
      {!panelOpen && (
        <button
          onClick={() => setPanelOpen(true)}
          aria-label={`付箋パネルを開く（${notes.length}件）`}
          title="付箋パネルを開く"
          className="fixed right-0 top-24 z-20 hidden flex-col items-end gap-1 rounded-l-lg border border-r-0 border-rule bg-sheet py-2 pl-2 shadow-sm hover:border-muted lg:flex"
        >
          <span aria-hidden className="pr-2 text-xs text-muted">‹ 付箋</span>
          {NOTE_KINDS.map((k) => (
            <span
              key={k.type}
              className={`rounded-l-sm py-0.5 pl-2 pr-2.5 text-xs font-semibold tabular-nums ${KIND_STYLE[k.type].card} ${KIND_STYLE[k.type].text} ${counts[k.type] === 0 ? "opacity-40" : ""}`}
            >
              {k.label} {counts[k.type]}
            </span>
          ))}
        </button>
      )}

      {/* スマホ: パネルを開くボタン */}
      {!sheetOpen && (
        <button
          onClick={() => setSheetOpen(true)}
          className="fixed bottom-4 right-4 z-20 rounded-full bg-accent px-4 py-2 text-sm font-semibold text-white shadow-lg lg:hidden"
        >
          付箋 {notes.length}件
        </button>
      )}

      <aside
        aria-label="付箋"
        className={`${sheetOpen ? "" : "hidden"} ${panelOpen ? "lg:block" : "lg:hidden"} fixed inset-x-0 bottom-0 z-30 max-h-[65dvh] overflow-y-auto rounded-t-xl border-t border-rule bg-paper px-4 pb-6 pt-3 shadow-[0_-8px_24px_rgba(30,39,51,0.12)] lg:sticky lg:top-4 lg:z-auto lg:max-h-[calc(100dvh-2rem)] lg:self-start lg:rounded-none lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none`}
      >
        {/* パネルの見出し。パネル内をスクロールしても上に残る */}
        <div className="sticky top-0 z-10 -mx-4 mb-3 space-y-1.5 bg-paper px-4 pb-2 pt-1 lg:mx-0 lg:px-0">
          <div className="flex items-center gap-2">
            <ModeSwitch mode={mode} baseHref={baseHref} />
            <button onClick={() => setSheetOpen(false)} className="ml-auto whitespace-nowrap text-sm text-muted lg:hidden">
              閉じる
            </button>
            <button
              onClick={() => setPanelOpen(false)}
              title="付箋パネルを畳んで本文だけを表示"
              className="ml-auto hidden whitespace-nowrap rounded-md px-2 py-1 text-sm text-muted hover:bg-sheet hover:text-ink lg:block"
            >
              畳む ›
            </button>
          </div>
          <div className="flex items-center gap-3 text-xs text-muted">
            <span>{notes.length}件</span>
            <LiveDot live={live} />
          </div>
        </div>

        {draft && (
          <Composer
            draft={draft}
            documentId={documentId}
            versionNo={versionNo}
            onType={(type) => setDraft({ ...draft, type })}
            onDone={() => {
              setDraft(null);
              router.refresh();
            }}
            onCancel={() => setDraft(null)}
          />
        )}

        {notes.length === 0 && !draft && (
          <p className="text-sm leading-relaxed text-muted">
            本文のテキストを選ぶと、疑問・修正・補足のボタンが出ます。選んだ箇所に付箋を貼れます。
          </p>
        )}

        <NoteGroup
          title="未解決"
          hint="未解決の疑問・未対応の修正・補足"
          count={ordered.open.length}
          folded={folded.open}
          onToggle={() => setGroupFolded("open", !folded.open)}
        >
          <NoteList notes={ordered.open} role={role} activeIds={activeIds} onJump={jumpTo} isApprox={(id) => !!spans[id]?.fuzzy} />
        </NoteGroup>

        <NoteGroup
          title="解決済み"
          hint="解決済みの疑問・反映済みの修正"
          count={ordered.done.length}
          folded={folded.done}
          onToggle={() => setGroupFolded("done", !folded.done)}
        >
          <NoteList notes={ordered.done} role={role} activeIds={activeIds} onJump={jumpTo} canJump={(id) => !!spans[id]} isApprox={(id) => !!spans[id]?.fuzzy} />
        </NoteGroup>

        {ordered.lost.length > 0 && (
          <NoteGroup
            title="位置不明"
            hint="mdが修正され、元の文章が見つからなくなった付箋"
            count={ordered.lost.length}
            folded={folded.lost}
            onToggle={() => setGroupFolded("lost", !folded.lost)}
          >
            <NoteList notes={ordered.lost} role={role} activeIds={[]} />
          </NoteGroup>
        )}
      </aside>
    </div>
  );
}

/* ------------------------------------------------------------------ */

export function LiveDot({ live }: { live: boolean }) {
  return (
    <span
      title={live ? "ほかの人の付箋や返信が自動で反映されます" : "自動反映に接続していません（再読み込みで最新になります）"}
      className="flex items-center gap-1 text-xs text-muted"
    >
      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${live ? "bg-[#3a9a5b]" : "bg-rule"}`} />
      <span className="whitespace-nowrap">{live ? "自動反映" : "未接続"}</span>
    </span>
  );
}

type GroupKey = "open" | "done" | "lost";
const isDone = (n: NoteView) => n.type !== "note" && n.status === "done";

function NoteGroup({
  title,
  hint,
  count,
  folded,
  onToggle,
  children,
}: {
  title: string;
  hint: string;
  count: number;
  folded: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const id = `note-group-${title}`;
  return (
    <section className="mt-2 border-t border-rule first-of-type:border-t-0">
      <button
        onClick={onToggle}
        aria-expanded={!folded}
        aria-controls={id}
        title={hint}
        className="flex w-full items-center gap-2 py-2 text-left text-sm hover:text-accent"
      >
        <span aria-hidden className={`inline-block w-3 text-muted transition-transform ${folded ? "" : "rotate-90"}`}>
          ›
        </span>
        <span className="font-semibold">{title}</span>
        <span className="tabular-nums text-muted">{count}件</span>
      </button>
      {!folded && (
        <div id={id} className="pb-3">
          {count === 0 ? <p className="pl-5 text-xs text-muted">ありません</p> : children}
        </div>
      )}
    </section>
  );
}

function NoteList({
  notes,
  role,
  activeIds,
  onJump,
  canJump = () => true,
  isApprox = () => false,
}: {
  notes: NoteView[];
  role: Role;
  activeIds: string[];
  onJump?: (id: string) => void;
  canJump?: (id: string) => boolean;
  isApprox?: (id: string) => boolean;
}) {
  return (
    <ol className="space-y-3">
      {notes.map((n, i) => {
        const section = n.headingPath.at(-1);
        const prev = notes[i - 1]?.headingPath.at(-1);
        return (
          <li key={n.id}>
            {onJump && section && section !== prev && (
              <p className="mb-1 mt-3 truncate text-xs text-muted first:mt-0">{section}</p>
            )}
            <NoteCard
              note={n}
              role={role}
              active={activeIds.includes(n.id)}
              onJump={onJump && canJump(n.id) ? () => onJump(n.id) : undefined}
              approx={isApprox(n.id)}
            />
          </li>
        );
      })}
    </ol>
  );
}

function ModeSwitch({ mode, baseHref }: { mode: "me" | "all"; baseHref: string }) {
  return (
    <nav aria-label="表示する付箋" className="inline-flex rounded-md border border-rule bg-sheet p-0.5 text-sm">
      {(
        [
          ["me", "自分の付箋"],
          ["all", "全員の付箋"],
        ] as const
      ).map(([key, label]) => (
        <Link
          key={key}
          href={key === "me" ? baseHref : `${baseHref}?view=all`}
          scroll={false}
          replace
          aria-current={mode === key ? "page" : undefined}
          className={`whitespace-nowrap rounded px-3 py-1 ${mode === key ? "bg-accent-soft font-semibold text-accent" : "text-muted hover:text-ink"}`}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

function KindPicker({ value, onChange }: { value: NoteKind; onChange: (t: NoteKind) => void }) {
  return (
    <div role="radiogroup" aria-label="種類" className="flex gap-1">
      {NOTE_KINDS.map((k) => (
        <button
          key={k.type}
          type="button"
          role="radio"
          aria-checked={value === k.type}
          onClick={() => onChange(k.type)}
          className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
            value === k.type ? `${KIND_STYLE[k.type].card} ${KIND_STYLE[k.type].text} ring-1 ring-current` : "text-muted"
          }`}
        >
          {k.label}
        </button>
      ))}
    </div>
  );
}

export function Quote({ text }: { text: string }) {
  return (
    <blockquote className="border-l-2 border-ink/20 pl-2 text-xs leading-relaxed text-muted">
      <MathText text={text} max={90} />
    </blockquote>
  );
}

function Composer({
  draft,
  documentId,
  versionNo,
  onType,
  onDone,
  onCancel,
}: {
  draft: Draft;
  documentId: string;
  versionNo: number;
  onType: (t: NoteKind) => void;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [body, setBody] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);

  const placeholder = {
    question: "何が分からないか",
    fix: "どう直すべきか",
    note: "補足したいこと",
    homework: "次回までに調べること・やること",
  }[draft.type];

  function save() {
    setError(undefined);
    start(async () => {
      const { span: _span, ...rest } = draft;
      const res = await createNoteAction({ documentId, versionNo, ...rest, body });
      if (res.error) setError(res.error);
      else onDone();
    });
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className={`mb-5 space-y-2 rounded-md p-3 ${KIND_STYLE[draft.type].card}`}
    >
      <KindPicker value={draft.type} onChange={onType} />
      <Quote text={draft.exact} />
      <textarea
        ref={ref}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
          if (e.key === "Escape") onCancel();
        }}
        maxLength={LIMITS.body}
        rows={4}
        placeholder={placeholder}
        aria-label="付箋の内容"
        className="block w-full rounded border border-rule bg-sheet px-2 py-1.5 text-sm outline-none focus:border-accent"
      />
      {error && <p role="alert" className="text-xs text-fix">{error}</p>}
      <div className="flex items-center gap-2">
        <button disabled={pending || !body.trim()} className="rounded-md bg-accent px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50">
          {pending ? "貼っています…" : "付箋を貼る"}
        </button>
        <button type="button" onClick={onCancel} className="px-2 py-1.5 text-sm text-muted">
          やめる
        </button>
        <span className="ml-auto hidden text-xs text-muted sm:inline">Ctrl+Enter で貼る</span>
      </div>
    </form>
  );
}

export function NoteCard({
  note,
  role,
  active,
  onJump,
  hideQuote = false,
  viewHref,
  approx = false,
}: {
  note: NoteView;
  role: Role;
  active: boolean;
  onJump?: () => void;
  /** 引用を出さない（付箋一覧で、まとめた引用を上に出すとき） */
  hideQuote?: boolean;
  /** 本文の該当箇所へのリンク（付箋一覧から使う） */
  viewHref?: string;
  /** 本文が変わったため、近い文章に付け直した付箋か */
  approx?: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [replying, setReplying] = useState(false);
  const [body, setBody] = useState(note.body);
  const [type, setType] = useState<NoteKind>(note.type);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  // 種類を変えたら、サーバの応答（長い資料だと数秒）を待たずにカードを切り替える
  // （新しい付箋のデータが届いたら、手元の切り替えをやめてサーバの値を使う）
  const [localType, setLocalType] = useState<NoteKind | null>(null);
  useEffect(() => setLocalType(null), [note.type, note.status]);
  const shown =
    localType && localType !== note.type
      ? { type: localType, status: "open" as NoteState }
      : { type: note.type, status: note.status };
  const style = KIND_STYLE[shown.type];
  const status = statusLabel(shown.type, shown.status);
  const action = statusActionLabel(shown.type, shown.status);
  const done = shown.status === "done" && shown.type !== "note";

  function act(fn: () => Promise<{ error?: string }>, after?: () => void) {
    setError(undefined);
    start(async () => {
      const res = await fn();
      if (res.error) setError(res.error);
      else {
        after?.();
        router.refresh();
      }
    });
  }

  return (
    <article
      id={`note-${note.id}`}
      className={`rounded-md p-3 text-sm ${done ? "bg-[#eef1f5]" : style.card} ${active ? "ring-2 ring-accent" : ""}`}
    >
      <header className="mb-1.5 flex items-center gap-2 text-xs">
        <span className={`font-bold ${done ? "text-muted" : style.text}`}>{kindLabel(shown.type)}</span>
        {status && <span className={done ? "text-muted" : "font-semibold"}>{status}</span>}
        {approx && (
          <span
            title="付箋を貼ったあとで本文が書き換わったため、いちばん近い文章に付け直しています。引用は貼ったときの文章です"
            className="rounded border border-ink/20 px-1 text-[0.65rem] text-muted"
          >
            位置を推定
          </span>
        )}
        <span className="ml-auto truncate text-muted">{note.mine ? `${note.authorName}（自分）` : note.authorName}</span>
      </header>

      {hideQuote ? null : onJump ? (
        <button onClick={onJump} className="mb-2 block w-full text-left hover:opacity-80" title="本文の該当箇所へ">
          <Quote text={note.exact} />
        </button>
      ) : (
        <div className="mb-2">
          <Quote text={note.exact} />
          {note.headingPath.length > 0 && <p className="mt-1 text-xs text-muted">元の場所: {note.headingPath.join(" › ")}</p>}
        </div>
      )}

      {editing ? (
        <div className="space-y-2">
          <KindPicker value={type} onChange={setType} />
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            maxLength={LIMITS.body}
            rows={4}
            aria-label="付箋の内容"
            className="block w-full rounded border border-rule bg-sheet px-2 py-1.5 outline-none focus:border-accent"
          />
          <div className="flex gap-2">
            <button
              disabled={pending || !body.trim()}
              onClick={() => act(() => updateNoteAction(note.id, { body, type }), () => setEditing(false))}
              className="rounded-md bg-accent px-3 py-1 text-xs font-semibold text-white disabled:opacity-50"
            >
              保存
            </button>
            <button
              onClick={() => {
                setEditing(false);
                setBody(note.body);
                setType(note.type);
              }}
              className="px-2 py-1 text-xs text-muted"
            >
              やめる
            </button>
          </div>
        </div>
      ) : (
        <p className="whitespace-pre-wrap break-words leading-relaxed">{note.body}</p>
      )}

      {error && <p role="alert" className="mt-1 text-xs text-fix">{error}</p>}

      {!editing && (
        <footer className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs">
          {!replying && (
            <button onClick={() => setReplying(true)} className="font-semibold text-accent hover:underline">
              返信
            </button>
          )}
          {viewHref && (
            <Link href={viewHref} className="text-muted hover:text-ink">
              本文で見る
            </Link>
          )}
          {action && (
            <button
              disabled={pending}
              onClick={() => act(() => setNoteStatusAction(note.id, note.status === "open" ? "done" : "open"))}
              className="font-semibold text-accent hover:underline disabled:opacity-50"
            >
              {action}
            </button>
          )}
          {/* 種類の変更（疑問 → 宿題 など）。勉強会中に進行役も変えられるよう、メンバーなら誰でも */}
          <label className="flex items-center gap-1 text-muted">
            種類
            <select
              value={shown.type}
              disabled={pending}
              onChange={(e) => {
                const t = e.target.value as NoteKind;
                setLocalType(t);
                act(async () => {
                  const res = await setNoteTypeAction(note.id, t);
                  if (res.error) setLocalType(null);
                  return res;
                });
              }}
              aria-label="付箋の種類を変える"
              className="rounded border border-rule/0 bg-transparent py-0 text-xs text-muted hover:border-rule focus:border-accent"
            >
              {NOTE_KINDS.map((k) => (
                <option key={k.type} value={k.type}>
                  {k.label}
                </option>
              ))}
            </select>
          </label>
          {note.mine && (
            <button onClick={() => setEditing(true)} className="text-muted hover:text-ink">
              編集
            </button>
          )}
          {(note.mine || role === "owner") && (
            <button
              disabled={pending}
              onClick={() => {
                if (confirm("この付箋を削除しますか？")) act(() => trashNoteAction(note.id));
              }}
              className="text-muted hover:text-fix disabled:opacity-50"
            >
              削除
            </button>
          )}
        </footer>
      )}

      {(note.replies.length > 0 || replying) && (
        <div className="mt-3 space-y-2 border-t border-ink/10 pt-2">
          {note.replies.map((r) => (
            <ReplyItem key={r.id} reply={r} role={role} />
          ))}
          {replying && <ReplyForm note={{ ...note, type: shown.type, status: shown.status }} onClose={() => setReplying(false)} />}
        </div>
      )}
    </article>
  );
}

function timeLabel(iso: string) {
  const d = new Date(iso);
  return d.toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function ReplyItem({ reply, role }: { reply: ReplyView; role: Role }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(reply.body);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  function act(fn: () => Promise<{ error?: string }>, after?: () => void) {
    setError(undefined);
    start(async () => {
      const res = await fn();
      if (res.error) setError(res.error);
      else {
        after?.();
        router.refresh();
      }
    });
  }

  return (
    <div className="text-xs">
      <div className="mb-0.5 flex items-baseline gap-2 text-muted">
        <span className="font-semibold text-ink">{reply.mine ? `${reply.authorName}（自分）` : reply.authorName}</span>
        <time dateTime={reply.createdAt}>{timeLabel(reply.createdAt)}</time>
        {!editing && (
          <span className="ml-auto flex gap-2">
            {reply.mine && (
              <button onClick={() => setEditing(true)} className="hover:text-ink">
                編集
              </button>
            )}
            {(reply.mine || role === "owner") && (
              <button
                disabled={pending}
                onClick={() => confirm("この返信を削除しますか？") && act(() => trashReplyAction(reply.id))}
                className="hover:text-fix disabled:opacity-50"
              >
                削除
              </button>
            )}
          </span>
        )}
      </div>
      {editing ? (
        <div className="space-y-1.5">
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            maxLength={LIMITS.body}
            rows={3}
            aria-label="返信の内容"
            className="block w-full rounded border border-rule bg-sheet px-2 py-1.5 text-sm outline-none focus:border-accent"
          />
          <div className="flex gap-2">
            <button
              disabled={pending || !body.trim()}
              onClick={() => act(() => updateReplyAction(reply.id, { body }), () => setEditing(false))}
              className="rounded-md bg-accent px-3 py-1 font-semibold text-white disabled:opacity-50"
            >
              保存
            </button>
            <button
              onClick={() => {
                setEditing(false);
                setBody(reply.body);
              }}
              className="px-2 py-1 text-muted"
            >
              やめる
            </button>
          </div>
        </div>
      ) : (
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{reply.body}</p>
      )}
      {error && <p role="alert" className="mt-1 text-fix">{error}</p>}
    </div>
  );
}

function ReplyForm({ note, onClose }: { note: NoteView; onClose: () => void }) {
  const router = useRouter();
  const [body, setBody] = useState("");
  const [resolve, setResolve] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const canResolve = note.type !== "note" && note.status === "open";
  const resolveLabel = resolveWithReplyLabel(note.type) ?? "";

  function send() {
    if (!body.trim()) return;
    setError(undefined);
    start(async () => {
      const res = await createReplyAction(note.id, { body, resolve: canResolve && resolve });
      if (res.error) setError(res.error);
      else {
        onClose();
        router.refresh();
      }
    });
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
      className="space-y-1.5"
    >
      <textarea
        ref={ref}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send();
          if (e.key === "Escape") onClose();
        }}
        maxLength={LIMITS.body}
        rows={3}
        placeholder={note.type === "question" ? "回答や、勉強会での結論" : note.type === "homework" ? "調べた結果や進み具合" : "返信"}
        aria-label="返信の内容"
        className="block w-full rounded border border-rule bg-sheet px-2 py-1.5 text-sm outline-none focus:border-accent"
      />
      {canResolve && (
        <label className="flex items-center gap-1.5 text-xs">
          <input type="checkbox" checked={resolve} onChange={(e) => setResolve(e.target.checked)} />
          {resolveLabel}
        </label>
      )}
      {error && <p role="alert" className="text-xs text-fix">{error}</p>}
      <div className="flex items-center gap-2 text-xs">
        <button disabled={pending || !body.trim()} className="rounded-md bg-accent px-3 py-1 font-semibold text-white disabled:opacity-50">
          {pending ? "送信中…" : "返信する"}
        </button>
        <button type="button" onClick={onClose} className="px-2 py-1 text-muted">
          やめる
        </button>
      </div>
    </form>
  );
}
