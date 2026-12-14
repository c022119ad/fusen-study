"use client";

import { sha256 as nobleSha256 } from "@noble/hashes/sha2.js";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type ReactNode } from "react";
import {
  commitUploadAction,
  createFolderAction,
  createMarkdownAction,
  deletePathAction,
  movePathAction,
  planUploadAction,
  previewMoveAction,
} from "@/app/actions";
import { Button, ErrorText, NoteTabs } from "@/components/ui";
import { formatBytes, isIgnored, isMarkdown, ruleFor } from "@/lib/file-rules";
import type { TreeEntry, UploadPlanItem } from "@/lib/tree";

/*
 * 勉強会のツリー（GitHub の contents/ のような一覧）。
 * フォルダを開く・フォルダや md を作る・ファイルやフォルダを上げる（ドラッグでも）・名前を変える・移す・消す。
 */

type Picked = { path: string; file: File };
type Prepared = { path: string; file: File; sha256: string; md?: string };

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
/** SHA-256。https でない環境では crypto.subtle が使えないので JS 版で計算する */
async function sha256Hex(data: ArrayBuffer | Uint8Array) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (globalThis.crypto?.subtle) return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource)));
  return hex(nobleSha256(bytes));
}

/** ドラッグで入れられたファイル・フォルダを、パスつきで集める */
async function collectDropped(items: DataTransferItemList): Promise<Picked[]> {
  const out: Picked[] = [];
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
      out.push({ path: prefix + entry.name, file });
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
        if (batch.length === 0) break;
        for (const e of batch) await walk(e, `${prefix}${entry.name}/`);
      }
    }
  };
  const entries = [...items].map((i) => i.webkitGetAsEntry()).filter((e): e is FileSystemEntry => !!e);
  for (const e of entries) await walk(e, "");
  return out;
}

const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");
const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

/* ---------- アイコン ---------- */

function Icon({ kind }: { kind: "folder" | "md" | "file" | "image" }) {
  const common = { width: 18, height: 18, viewBox: "0 0 24 24", "aria-hidden": true } as const;
  if (kind === "folder")
    return (
      <svg {...common} className="shrink-0 text-[#54aeff]">
        <path fill="currentColor" d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2H19.5A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
      </svg>
    );
  return (
    <svg {...common} className="shrink-0 text-muted">
      <path fill="none" stroke="currentColor" strokeWidth="1.5" d="M6 3.5h8l4 4v13H6z M14 3.5v4h4" />
      {kind === "md" && <path fill="currentColor" d="M8.5 16v-4.5l1.5 2 1.5-2V16h-1v-2.3l-.5.7-.5-.7V16zM13 13.5h1v-2h1v2h1L14.5 16z" />}
      {kind === "image" && <path fill="currentColor" d="M8 17l2.5-3.5 2 2.5 1.5-2 2 3z" />}
    </svg>
  );
}

/* ---------- 小さなダイアログ ---------- */

function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/30 p-4 pt-[10vh]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onKeyDown={(e) => e.key === "Escape" && onClose()}
    >
      <div role="dialog" aria-modal="true" aria-label={title} className="w-full max-w-lg rounded-lg bg-paper p-5 shadow-xl">
        <h2 className="mb-4 font-semibold">{title}</h2>
        {children}
      </div>
    </div>
  );
}

type Dialog =
  | { type: "folder" }
  | { type: "md" }
  | { type: "move"; entry: TreeEntry }
  | { type: "delete"; entry: TreeEntry }
  | { type: "upload"; items: Prepared[]; plan: UploadPlanItem[]; missing: string[] };

export function Explorer({
  groupId,
  dir,
  entries,
  canEdit,
  folders,
}: {
  groupId: string;
  dir: string;
  entries: TreeEntry[];
  canEdit: boolean;
  folders: string[];
}) {
  const router = useRouter();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [drag, setDrag] = useState(false);
  const [notice, setNotice] = useState<string>();
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);

  const base = `/groups/${groupId}`;
  const dirHref = (d: string) => (d ? `${base}?dir=${encodeURIComponent(d)}` : base);
  const fileUrl = (e: Extract<TreeEntry, { kind: "file" }>) =>
    `/api/groups/${groupId}/tree/${encodePath(e.path)}?h=${e.sha256.slice(0, 16)}`;

  function close() {
    setDialog(null);
    setError(undefined);
  }

  /* ---- アップロード ---- */

  async function prepare(picked: Picked[]) {
    setNotice(undefined);
    setError(undefined);
    const skipped: string[] = [];
    const items: Prepared[] = [];
    setBusy("ファイルを読んでいます…");
    try {
      for (const p of picked) {
        if (isIgnored(p.path)) continue;
        if (!isMarkdown(p.path) && !ruleFor(p.path)) {
          skipped.push(p.path);
          continue;
        }
        const buf = await p.file.arrayBuffer();
        const sha = await sha256Hex(buf);
        if (isMarkdown(p.path)) {
          let text: string;
          try {
            text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
          } catch {
            skipped.push(`${p.path}（UTF-8 ではありません）`);
            continue;
          }
          // md は本文を送り、ハッシュは本文の文字列から計算し直す（改行コードなどの差をそろえる）
          items.push({ path: p.path, file: p.file, md: text, sha256: await sha256Hex(new TextEncoder().encode(text)) });
        } else items.push({ path: p.path, file: p.file, sha256: sha });
      }
      if (skipped.length) setNotice(`受け付けていない種類なので外しました: ${skipped.join("、")}`);
      if (items.length === 0) {
        setBusy(undefined);
        return;
      }
      const res = await planUploadAction(groupId, {
        dir,
        items: items.map((i) => ({ path: i.path, sha256: i.sha256, size: i.md !== undefined ? new Blob([i.md]).size : i.file.size })),
      });
      setBusy(undefined);
      if (!res.ok) return setError(res.error);
      setDialog({ type: "upload", items, plan: res.plan, missing: res.missing });
    } catch (e) {
      setBusy(undefined);
      setError(e instanceof Error ? e.message : "ファイルを読めませんでした");
    }
  }

  async function upload(items: Prepared[], missing: string[]) {
    setError(undefined);
    const need = new Map<string, Prepared>();
    for (const i of items) if (i.md === undefined && missing.includes(i.sha256) && !need.has(i.sha256)) need.set(i.sha256, i);
    const total = [...need.values()].reduce((a, f) => a + f.file.size, 0);
    let sent = 0;
    try {
      for (const f of need.values()) {
        setBusy(`ファイルを送っています… ${formatBytes(sent)} / ${formatBytes(total)}`);
        const r = await fetch(`/api/groups/${groupId}/files`, {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            "X-File-Path": encodeURIComponent(f.path),
            "X-File-Sha256": f.sha256,
          },
          body: f.file,
        });
        if (!r.ok) {
          const body = (await r.json().catch(() => null)) as { error?: string } | null;
          throw new Error(`${f.path}: ${body?.error ?? `送信に失敗しました（${r.status}）`}`);
        }
        sent += f.file.size;
      }
      setBusy("反映しています…");
      const res = await commitUploadAction(groupId, {
        dir,
        files: items.filter((i) => i.md === undefined).map((i) => ({ path: i.path, sha256: i.sha256 })),
        mds: items.filter((i) => i.md !== undefined).map((i) => ({ path: i.path, content: i.md! })),
      });
      setBusy(undefined);
      if (!res.ok) return setError(res.error);
      close();
      setNotice(
        [res.added && `${res.added} 件を追加`, res.replaced && `${res.replaced} 件を上書き`, res.same && `${res.same} 件は同じ中身なのでそのまま`]
          .filter(Boolean)
          .join("、") + "しました。",
      );
      router.refresh();
    } catch (e) {
      setBusy(undefined);
      setError(e instanceof Error ? e.message : "送信に失敗しました");
    }
  }

  function onPicked(e: React.ChangeEvent<HTMLInputElement>) {
    const files = [...(e.target.files ?? [])];
    e.target.value = "";
    void prepare(files.map((file) => ({ path: file.webkitRelativePath || file.name, file })));
  }

  async function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDrag(false);
    if (!canEdit || busy) return;
    void prepare(await collectDropped(e.dataTransfer.items));
  }

  const crumbs = dir ? dir.split("/") : [];

  return (
    <section
      onDragOver={(e) => {
        if (!canEdit || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag(false);
      }}
      onDrop={onDrop}
      className="relative"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="フォルダの場所" className="flex min-w-0 flex-wrap items-center gap-1 text-[15px]">
          <Link href={dirHref("")} className={crumbs.length ? "font-semibold text-accent hover:underline" : "font-semibold"}>
            ファイル
          </Link>
          {crumbs.map((c, i) => {
            const p = crumbs.slice(0, i + 1).join("/");
            const last = i === crumbs.length - 1;
            return (
              <span key={p} className="flex items-center gap-1">
                <span className="text-muted">/</span>
                {last ? (
                  <span className="font-semibold" aria-current="page">
                    {c}
                  </span>
                ) : (
                  <Link href={dirHref(p)} className="text-accent hover:underline">
                    {c}
                  </Link>
                )}
              </span>
            );
          })}
        </nav>
        {canEdit && (
          <div className="flex flex-wrap gap-2 text-sm">
            <button type="button" onClick={() => setDialog({ type: "folder" })} className="rounded-md border border-rule bg-sheet px-3 py-1.5 hover:border-muted">
              新しいフォルダ
            </button>
            <button type="button" onClick={() => setDialog({ type: "md" })} className="rounded-md border border-rule bg-sheet px-3 py-1.5 hover:border-muted">
              新しい md
            </button>
            <button type="button" onClick={() => folderRef.current?.click()} className="rounded-md border border-rule bg-sheet px-3 py-1.5 hover:border-muted">
              フォルダを上げる
            </button>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="rounded-md bg-accent px-3 py-1.5 font-semibold text-white hover:bg-[#263f93]"
            >
              ファイルを上げる
            </button>
            <input ref={fileRef} type="file" hidden multiple onChange={onPicked} />
            <input ref={folderRef} type="file" hidden multiple {...({ webkitdirectory: "" } as Record<string, string>)} onChange={onPicked} />
          </div>
        )}
      </div>

      {busy && (
        <p role="status" className="mb-3 rounded-md bg-accent-soft px-4 py-2 text-sm">
          {busy}
        </p>
      )}
      {notice && (
        <p role="status" className="mb-3 rounded-md bg-sheet px-4 py-2 text-sm">
          {notice}
        </p>
      )}
      {!dialog && error && (
        <div className="mb-3">
          <ErrorText>{error}</ErrorText>
        </div>
      )}

      <div className={`overflow-hidden rounded-md border ${drag ? "border-accent ring-2 ring-accent/30" : "border-rule"}`}>
        {dir && (
          <Link href={dirHref(dirOf(dir))} className="flex items-center gap-3 border-b border-rule px-4 py-2 text-sm text-accent hover:bg-sheet">
            <span className="w-[18px] text-center">..</span>
          </Link>
        )}
        {entries.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-muted">
            {canEdit
              ? "空のフォルダです。ここにファイルやフォルダをドラッグするか、「ファイルを上げる」から追加してください。"
              : "まだ何もありません。"}
          </p>
        ) : (
          <ul>
            {entries.map((e) => (
              <Row
                key={e.path}
                e={e}
                href={e.kind === "folder" ? dirHref(e.path) : e.kind === "md" ? `${base}/docs/${e.id}` : fileUrl(e)}
                historyHref={e.kind === "file" ? `${base}/history?path=${encodeURIComponent(e.path)}` : undefined}
                canEdit={canEdit}
                onMove={() => setDialog({ type: "move", entry: e })}
                onDelete={() => setDialog({ type: "delete", entry: e })}
                deleteHref={e.kind === "md" ? `${base}/docs/${e.id}/delete` : undefined}
              />
            ))}
          </ul>
        )}
        {drag && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-md bg-accent-soft/80 text-sm font-semibold">
            ここに置くと「{dir || "いちばん上"}」に上げます
          </div>
        )}
      </div>
      {canEdit && (
        <p className="mt-2 text-xs text-muted">
          md は資料（付箋をつけられるページ）になります。md の中の図（![](assets01/fig.png) など）は、md の置き場所から見たパスで探します。
        </p>
      )}

      {dialog?.type === "folder" && (
        <NameDialog
          title="新しいフォルダ"
          label="フォルダ名"
          placeholder="assets01"
          error={error}
          onClose={close}
          onSubmit={async (name) => {
            const r = await createFolderAction(groupId, dir, name);
            if (!r.ok) return setError(r.error);
            close();
            router.refresh();
          }}
        />
      )}
      {dialog?.type === "md" && (
        <NameDialog
          title="新しい md"
          label="ファイル名"
          placeholder="lec03.md"
          error={error}
          onClose={close}
          onSubmit={async (name) => {
            const r = await createMarkdownAction(groupId, dir, name);
            if (r && !r.ok) setError(r.error);
          }}
        />
      )}
      {dialog?.type === "move" && (
        <MoveDialog groupId={groupId} entry={dialog.entry} folders={folders} onClose={close} onDone={() => (close(), router.refresh())} />
      )}
      {dialog?.type === "delete" && (
        <Modal title={`${dialog.entry.name} を消す`} onClose={close}>
          <p className="mb-4 text-sm">
            {dialog.entry.kind === "folder"
              ? "フォルダと、その中のファイルをすべて消します。ファイルは「履歴」から元に戻せます（中に md があるフォルダは消せません）。"
              : "ファイルを消します。あとで「履歴」から元に戻せます。"}
          </p>
          <ErrorText>{error}</ErrorText>
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" onClick={close} className="rounded-md px-3 py-1.5 text-sm text-muted hover:text-ink">
              やめる
            </button>
            <Button
              type="button"
              onClick={async () => {
                const r = await deletePathAction(groupId, dialog.entry.path);
                if (!r.ok) return setError(r.error);
                close();
                setNotice(`${dialog.entry.name} を消しました。`);
                router.refresh();
              }}
            >
              消す
            </Button>
          </div>
        </Modal>
      )}
      {dialog?.type === "upload" && (
        <UploadDialog
          dir={dir}
          plan={dialog.plan}
          busy={busy}
          error={error}
          onClose={close}
          onSubmit={(overwrite) => {
            const ok = new Set(
              dialog.plan
                .filter((p) => p.status === "new" || (p.status === "replace" && overwrite))
                .map((p) => p.path),
            );
            const full = (i: Prepared) => (dir ? `${dir}/${i.path}` : i.path).normalize("NFC");
            const items = dialog.items.filter((i) => ok.has(full(i)));
            if (items.length === 0) return close();
            void upload(items, dialog.missing);
          }}
        />
      )}
    </section>
  );
}

function Row({
  e,
  href,
  historyHref,
  canEdit,
  onMove,
  onDelete,
  deleteHref,
}: {
  e: TreeEntry;
  href: string;
  historyHref?: string;
  canEdit: boolean;
  onMove: () => void;
  onDelete: () => void;
  deleteHref?: string;
}) {
  const kind = e.kind === "file" && ruleFor(e.path)?.kind === "image" ? "image" : e.kind;
  const download = e.kind === "file" && ruleFor(e.path)?.kind === "download";
  return (
    <li className="group flex items-center gap-3 border-b border-rule px-4 py-2 last:border-b-0 hover:bg-sheet">
      <Icon kind={kind} />
      <span className="min-w-0 flex-1">
        {e.kind === "file" ? (
          <a href={href} {...(download ? { download: e.name } : { target: "_blank", rel: "noopener" })} className="block truncate hover:text-accent hover:underline">
            {e.name}
          </a>
        ) : (
          <Link href={href} className="block truncate hover:text-accent hover:underline">
            {e.name}
            {e.kind === "md" && e.title !== e.name.replace(/\.(md|markdown)$/i, "") && (
              <span className="ml-2 text-sm text-muted">{e.title}</span>
            )}
          </Link>
        )}
      </span>
      {e.kind === "md" && <NoteTabs row question={e.openQuestion} fix={e.openFix} note={e.noteCount} homework={e.openHomework} />}
      <span className="hidden w-28 shrink-0 text-right text-xs tabular-nums text-muted sm:block">
        {e.kind === "folder" ? `${e.items} 項目` : e.kind === "file" ? formatBytes(e.size) : ""}
      </span>
      <span className="hidden w-24 shrink-0 text-right text-xs tabular-nums text-muted md:block">
        {e.kind !== "folder" && e.updatedAt.toLocaleDateString("ja-JP")}
      </span>
      <span className="flex w-[9.5rem] shrink-0 justify-end gap-2 text-xs">
        {historyHref && (
          <Link href={historyHref} className="text-muted hover:text-ink">
            履歴
          </Link>
        )}
        {canEdit && (
          <>
            <button type="button" onClick={onMove} className="text-muted hover:text-ink">
              名前・移動
            </button>
            {deleteHref ? (
              <Link href={deleteHref} className="text-muted hover:text-ink">
                削除
              </Link>
            ) : (
              <button type="button" onClick={onDelete} className="text-muted hover:text-ink">
                削除
              </button>
            )}
          </>
        )}
      </span>
    </li>
  );
}

function NameDialog({
  title,
  label,
  placeholder,
  error,
  onClose,
  onSubmit,
}: {
  title: string;
  label: string;
  placeholder: string;
  error?: string;
  onClose: () => void;
  onSubmit: (name: string) => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      <form
        onSubmit={async (ev) => {
          ev.preventDefault();
          setPending(true);
          await onSubmit(String(new FormData(ev.currentTarget).get("name") ?? ""));
          setPending(false);
        }}
      >
        <label className="block text-sm">
          {label}
          <input name="name" required autoFocus placeholder={placeholder} className="mt-1 block w-full rounded-md border border-rule bg-white px-3 py-2" />
        </label>
        <div className="mt-2">
          <ErrorText>{error}</ErrorText>
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-md px-3 py-1.5 text-sm text-muted hover:text-ink">
            やめる
          </button>
          <Button type="submit" disabled={pending}>
            作る
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function MoveDialog({
  groupId,
  entry,
  folders,
  onClose,
  onDone,
}: {
  groupId: string;
  entry: TreeEntry;
  folders: string[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [to, setTo] = useState(entry.path);
  const [error, setError] = useState<string>();
  const [broken, setBroken] = useState<{ title: string; path: string; link: string }[] | null>(null);
  const [pending, setPending] = useState(false);

  async function check(ev: React.FormEvent) {
    ev.preventDefault();
    setError(undefined);
    setPending(true);
    const r = await previewMoveAction(groupId, entry.path, to.trim().replace(/^\/+|\/+$/g, ""));
    setPending(false);
    if (!r.ok) return setError(r.error);
    if (r.broken.length === 0) return move(r.to);
    setBroken(r.broken);
  }
  async function move(target: string) {
    setPending(true);
    const r = await movePathAction(groupId, entry.path, target);
    setPending(false);
    if (!r.ok) return setError(r.error);
    onDone();
  }

  return (
    <Modal title={`${entry.name} の名前を変える・移す`} onClose={onClose}>
      <form onSubmit={check}>
        <label className="block text-sm">
          新しい場所（いちばん上からのパス）
          <input
            value={to}
            onChange={(e) => {
              setTo(e.target.value);
              setBroken(null);
            }}
            autoFocus
            list="tree-folders"
            className="mt-1 block w-full rounded-md border border-rule bg-white px-3 py-2 font-mono text-sm"
          />
          <datalist id="tree-folders">
            {folders.map((f) => (
              <option key={f} value={`${f}/${entry.name}`} />
            ))}
          </datalist>
        </label>
        <p className="mt-1 text-xs text-muted">例: {entry.kind === "folder" ? "assets/lec01" : `assets01/${entry.name}`}。フォルダの中へ移すときは「フォルダ名/」を前に付けます。</p>
        {broken && (
          <div className="mt-3 rounded-md bg-[#fff4e5] px-3 py-2 text-sm">
            <p className="mb-1 font-semibold">md の中のリンクが {broken.length} 件切れます（リンクは自動では書き換えません）</p>
            <ul className="max-h-40 list-disc overflow-y-auto pl-5 text-xs">
              {broken.map((b, i) => (
                <li key={i}>
                  {b.path}（{b.title}）: <code>{b.link}</code>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="mt-2">
          <ErrorText>{error}</ErrorText>
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-md px-3 py-1.5 text-sm text-muted hover:text-ink">
            やめる
          </button>
          {broken ? (
            <Button type="button" disabled={pending} onClick={() => move(to.trim().replace(/^\/+|\/+$/g, ""))}>
              それでも移す
            </Button>
          ) : (
            <Button type="submit" disabled={pending}>
              変える
            </Button>
          )}
        </div>
      </form>
    </Modal>
  );
}

const STATUS_LABEL: Record<UploadPlanItem["status"], string> = {
  new: "追加",
  replace: "上書き",
  same: "同じ中身",
  blocked: "置けない",
};

function UploadDialog({
  dir,
  plan,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  dir: string;
  plan: UploadPlanItem[];
  busy?: string;
  error?: string;
  onClose: () => void;
  onSubmit: (overwrite: boolean) => void;
}) {
  const [overwrite, setOverwrite] = useState(true);
  const count = (s: UploadPlanItem["status"]) => plan.filter((p) => p.status === s).length;
  const n = count("new") + (overwrite ? count("replace") : 0);
  return (
    <Modal title={`「${dir || "いちばん上"}」に上げる`} onClose={onClose}>
      <ul className="mb-3 max-h-72 overflow-y-auto rounded-md border border-rule text-sm">
        {plan.map((p) => (
          <li key={p.path} className="flex items-center gap-2 border-b border-rule px-3 py-1.5 last:border-b-0">
            <span
              className={`w-16 shrink-0 rounded px-1.5 text-center text-xs ${
                p.status === "new"
                  ? "bg-accent-soft"
                  : p.status === "replace"
                    ? "bg-[#fff4e5]"
                    : p.status === "blocked"
                      ? "bg-[#fde8e8]"
                      : "bg-sheet text-muted"
              }`}
            >
              {STATUS_LABEL[p.status]}
            </span>
            <span className="min-w-0 flex-1 truncate font-mono text-xs">{dir ? p.path.slice(dir.length + 1) : p.path}</span>
            {p.kind === "md" && <span className="text-xs text-muted">資料</span>}
            {p.reason && <span className="text-xs text-[#b42318]">{p.reason}</span>}
          </li>
        ))}
      </ul>
      {count("replace") > 0 && (
        <label className="mb-2 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
          同じ名前のもの {count("replace")} 件を上書きする（前の中身は履歴に残ります。md は新しい版になります）
        </label>
      )}
      <ErrorText>{error}</ErrorText>
      {busy && <p className="text-sm text-muted">{busy}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="rounded-md px-3 py-1.5 text-sm text-muted hover:text-ink">
          やめる
        </button>
        <Button type="button" disabled={!!busy || n === 0} onClick={() => onSubmit(overwrite)}>
          {n} 件を上げる
        </Button>
      </div>
    </Modal>
  );
}
