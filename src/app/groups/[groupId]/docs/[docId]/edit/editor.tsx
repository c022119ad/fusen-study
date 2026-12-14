"use client";

import Link from "next/link";
import { useDeferredValue, useEffect, useRef, useState, useTransition } from "react";
import { saveDocumentAction } from "@/app/actions";
import { MarkdownView, type DocAssets } from "@/components/markdown";
import { useScrollSync } from "./scroll-sync";
import { MathText } from "@/components/math-text";

type FixNote = { id: string; body: string; exact: string; authorName: string };

export function Editor({
  groupId,
  documentId,
  initialTitle,
  initialContent,
  baseVersion,
  fixNotes,
  assets,
}: {
  groupId: string;
  documentId: string;
  initialTitle: string;
  initialContent: string;
  baseVersion: number;
  fixNotes: FixNote[];
  /** プレビューに出す図（フォルダで登録した資料だけ） */
  assets?: DocAssets;
}) {
  const viewHref = `/groups/${groupId}/docs/${documentId}`;
  const [title, setTitle] = useState(initialTitle);
  const [content, setContent] = useState(initialContent);
  const [message, setMessage] = useState("");
  const [resolved, setResolved] = useState<string[]>([]);
  const [tab, setTab] = useState<"edit" | "preview">("edit");
  const [error, setError] = useState<string>();
  const [conflict, setConflict] = useState<number>();
  const [notFoundId, setNotFoundId] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();
  const preview = useDeferredValue(content);
  const textRef = useRef<HTMLTextAreaElement>(null);
  // 編集欄とプレビューのスクロールを、md の行で合わせる
  const previewRef = useRef<HTMLDivElement>(null);
  useScrollSync(textRef, previewRef, preview);
  const saving = useRef(false);

  const dirty = content !== initialContent || title !== initialTitle;

  // 保存せずにページを離れようとしたら確認する
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty && !saving.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function save() {
    setError(undefined);
    setConflict(undefined);
    saving.current = true;
    start(async () => {
      const res = await saveDocumentAction(groupId, documentId, {
        baseVersion,
        content,
        message: message.trim() || defaultMessage(resolved.length),
        title,
        resolvedNoteIds: resolved,
      });
      // 成功時はサーバ側で閲覧画面へ移動する
      saving.current = false;
      if (res?.error) {
        setError(res.error);
        setConflict(res.conflict);
      }
    });
  }

  /** 修正付箋の引用を、編集欄の本文から探して選択する */
  function findInSource(note: FixNote) {
    const ta = textRef.current;
    if (!ta) return;
    setTab("edit");
    const candidates = [note.exact, note.exact.slice(0, 40), note.exact.split("\n")[0]].filter((x) => x.trim().length >= 2);
    for (const c of candidates) {
      const i = content.indexOf(c);
      if (i >= 0) {
        setNotFoundId(undefined);
        requestAnimationFrame(() => {
          ta.focus();
          ta.setSelectionRange(i, i + c.length);
          // 選んだ位置が見えるようにスクロールする
          const line = content.slice(0, i).split("\n").length;
          const lh = parseFloat(getComputedStyle(ta).lineHeight) || 20;
          ta.scrollTop = Math.max(0, (line - 4) * lh);
        });
        return;
      }
    }
    setNotFoundId(note.id);
  }

  async function copyContent() {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <main className="mx-auto flex w-full max-w-[96rem] flex-col px-5 pb-40 pt-6">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Link href={viewHref} className="text-sm text-muted hover:text-ink">
          ← 閲覧に戻る
        </Link>
        <span className="rounded bg-fix-bg px-2 py-0.5 text-xs font-semibold text-fix">修正モード</span>
        <span className="text-xs text-muted">版{baseVersion}を編集中。保存すると版{baseVersion + 1}になります</span>
      </div>

      <label className="mb-4 block">
        <span className="sr-only">タイトル</span>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={200}
          aria-label="タイトル"
          className="w-full rounded-md border border-transparent bg-transparent px-2 py-1 text-xl font-bold outline-none hover:border-rule focus:border-accent focus:bg-sheet"
        />
      </label>

      {fixNotes.length > 0 && (
        <details open className="mb-4 rounded-md border border-fix/30 bg-fix-bg/40 px-4 py-2">
          <summary className="cursor-pointer text-sm font-semibold text-fix">未対応の修正付箋 {fixNotes.length}件</summary>
          <ul className="mt-2 space-y-2 pb-1">
            {fixNotes.map((n) => (
              <li key={n.id} className="flex flex-wrap items-start gap-x-4 gap-y-1 text-sm">
                <label className="flex min-w-0 flex-1 items-start gap-2">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={resolved.includes(n.id)}
                    onChange={(e) =>
                      setResolved((r) => (e.target.checked ? [...r, n.id] : r.filter((x) => x !== n.id)))
                    }
                  />
                  <span className="min-w-0">
                    <span className="block text-xs text-muted">
                      「<MathText text={n.exact} max={50} />」 {n.authorName}
                    </span>
                    <span className="block whitespace-pre-wrap break-words">{n.body}</span>
                  </span>
                </label>
                <span className="flex items-center gap-2 text-xs">
                  <button type="button" onClick={() => findInSource(n)} className="text-accent hover:underline">
                    本文で探す
                  </button>
                  {notFoundId === n.id && <span className="text-muted">見つかりません（書式記号の違いなど）</span>}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-xs text-muted">チェックした付箋は、保存したときに「反映済み」になります。</p>
        </details>
      )}

      {/* スマホ: 編集とプレビューを切り替える */}
      <div role="tablist" className="mb-2 inline-flex self-start rounded-md border border-rule bg-sheet p-0.5 text-sm lg:hidden">
        {(
          [
            ["edit", "編集"],
            ["preview", "プレビュー"],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={`rounded px-3 py-1 ${tab === k ? "bg-accent-soft font-semibold text-accent" : "text-muted"}`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className={tab === "edit" ? "" : "hidden lg:block"}>
          <p className="mb-1 hidden text-xs font-semibold text-muted lg:block">Markdown</p>
          <textarea
            ref={textRef}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            spellCheck={false}
            aria-label="本文（Markdown）"
            className="block h-[calc(100dvh-16rem)] min-h-[24rem] w-full resize-y rounded-md border border-rule bg-sheet p-4 font-mono text-sm leading-relaxed outline-none focus:border-accent"
          />
        </div>
        <div className={tab === "preview" ? "" : "hidden lg:block"}>
          <p className="mb-1 hidden text-xs font-semibold text-muted lg:block">プレビュー</p>
          <div
            ref={previewRef}
            className="h-[calc(100dvh-16rem)] min-h-[24rem] overflow-y-auto rounded-md border border-rule bg-sheet p-5"
          >
            <MarkdownView content={preview} assets={assets} sourceLines />
          </div>
        </div>
      </div>

      {/* 保存バー */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-rule bg-sheet/95 backdrop-blur">
        <div className="mx-auto flex max-w-[96rem] flex-wrap items-center gap-3 px-5 py-3">
          <input
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            maxLength={500}
            placeholder={`変更内容のメモ（空なら「${defaultMessage(resolved.length)}」）`}
            aria-label="変更内容のメモ"
            className="min-w-0 flex-1 rounded-md border border-rule bg-paper px-3 py-2 text-sm outline-none focus:border-accent"
          />
          <button
            onClick={save}
            disabled={pending || (!dirty && resolved.length === 0)}
            className="rounded-md bg-accent px-5 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            {pending ? "保存中…" : `保存して版${baseVersion + 1}にする`}
          </button>
          <Link
            href={viewHref}
            onClick={(e) => {
              if (dirty && !confirm("保存していない変更は失われます。閲覧に戻りますか？")) e.preventDefault();
            }}
            className="text-sm text-muted hover:text-ink"
          >
            やめる
          </Link>
          {error && (
            <div role="alert" className="w-full rounded-md bg-fix-bg px-3 py-2 text-sm text-fix">
              {error}
              {conflict !== undefined && (
                <span className="mt-1 flex flex-wrap gap-3 text-ink">
                  <button onClick={copyContent} className="font-semibold text-accent underline">
                    {copied ? "コピーしました" : "編集中の本文をコピー"}
                  </button>
                  <a href={`${viewHref}/edit`} className="font-semibold text-accent underline">
                    最新の版を開き直す
                  </a>
                  <span className="text-muted">（先にコピーしておくと、自分の変更を貼り直せます）</span>
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}

function defaultMessage(resolvedCount: number) {
  return resolvedCount > 0 ? `修正付箋${resolvedCount}件を反映` : "本文を修正";
}
