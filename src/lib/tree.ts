import "server-only";
import { and, eq, inArray, isNull, like, or, sql, type AnyColumn } from "drizzle-orm";
import { z } from "zod";
import { db, type Db, type Tx } from "@/db";
import { blobs, documentVersions, documents, groupFileHistory, groupFiles, groupFolders, notes, user } from "@/db/schema";
import { requireRole, setActor } from "./authz";
import { NotFoundError, ValidationError } from "./errors";
import { isMarkdown, linkedPaths, normalizePath, resolveRelative, ruleFor } from "./file-rules";
import { fileLimits, missingBlobs, sha256 } from "./files";
import { MAX_DOC_BYTES } from "./markdown";

/*
 * 勉強会ごとに1つのフォルダツリー（GitHub の contents/ のような見た目）。
 *   ・フォルダ   … group_folders（空のフォルダも残す）
 *   ・md         … documents（path にツリーの中の場所。本文は版で管理し、付箋がつく）
 *   ・その他     … group_files（今の中身）と group_file_history（置いた・消した・移した の記録）
 * 1つのパスは、フォルダ・md・ファイルのどれか1つだけ。
 * 名前を変えたり移したりしても、md の中のリンクは書き換えない（切れるリンクを先に知らせる）。
 */

const collator = new Intl.Collator("ja", { numeric: true, sensitivity: "base" });
export const naturalSort = (a: string, b: string) => collator.compare(a, b);

const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
const under = (p: string, dir: string) => p.startsWith(`${dir}/`);

/** 親フォルダのパスをすべて（a/b/c.png → a, a/b） */
function ancestors(path: string) {
  const segs = path.split("/");
  return segs.slice(0, -1).map((_, i) => segs.slice(0, i + 1).join("/"));
}

/** ツリーの中の場所として正しいか。空文字（いちばん上）は dir のときだけ許す */
function cleanDir(raw: string | null | undefined) {
  if (!raw) return "";
  const p = normalizePath(raw.replace(/\/+$/, ""));
  if (!p) throw new ValidationError("フォルダの場所が正しくありません");
  return p;
}
function cleanPath(raw: string) {
  const p = normalizePath(raw);
  if (!p) throw new ValidationError(`名前が正しくありません: ${raw}（/ や先頭の . は使えません）`);
  return p;
}
function cleanName(raw: string) {
  const name = raw.trim().normalize("NFC");
  if (!name || name.includes("/") || normalizePath(name) !== name)
    throw new ValidationError("名前に使えない文字が入っています（/ や先頭の . は使えません）");
  return name;
}

/** md の本文からタイトルを決める（最初の # 見出し。無ければファイル名） */
export function titleFromMarkdown(content: string, path: string) {
  const m = content.replace(/^---\n[\s\S]*?\n---\n/, "").match(/^#\s+(.+?)\s*#*\s*$/m);
  const t = (m?.[1] ?? baseName(path).replace(/\.(md|markdown)$/i, "")).trim();
  return t.slice(0, 200) || baseName(path);
}

type Kind = "folder" | "md" | "file";

/** そのパスに今あるもの */
export async function kindAt(conn: Db | Tx, groupId: string, path: string): Promise<Kind | null> {
  const [f] = await conn
    .select({ k: sql<number>`1` })
    .from(groupFolders)
    .where(and(eq(groupFolders.groupId, groupId), eq(groupFolders.path, path)));
  if (f) return "folder";
  const [d] = await conn
    .select({ k: sql<number>`1` })
    .from(documents)
    .where(and(eq(documents.groupId, groupId), eq(documents.path, path), isNull(documents.deletedAt)));
  if (d) return "md";
  const [g] = await conn
    .select({ k: sql<number>`1` })
    .from(groupFiles)
    .where(and(eq(groupFiles.groupId, groupId), eq(groupFiles.path, path)));
  return g ? "file" : null;
}

/** 親フォルダを作る（途中にファイルや md があれば止める） */
export async function ensureFolders(tx: Tx, userId: string, groupId: string, path: string) {
  for (const a of ancestors(path)) {
    const k = await kindAt(tx, groupId, a);
    if (k === "folder") continue;
    if (k) throw new ValidationError(`${a} は${k === "md" ? " md" : "ファイル"}なので、その下には置けません`);
    await tx.insert(groupFolders).values({ groupId, path: a, createdBy: userId });
  }
}

/* ---------------- 見る ---------------- */

export type TreeEntry =
  | { kind: "folder"; path: string; name: string; items: number }
  | {
      kind: "md";
      path: string;
      name: string;
      id: string;
      title: string;
      updatedAt: Date;
      openQuestion: number;
      openFix: number;
      openHomework: number;
      noteCount: number;
    }
  | { kind: "file"; path: string; name: string; size: number; sha256: string; updatedAt: Date; updatedBy: string | null };

/** フォルダの中身（フォルダ → md・ファイルを名前順）。メンバーなら見られる */
export async function listDir(userId: string, groupId: string, rawDir?: string | null) {
  const role = await requireRole(db, userId, groupId);
  let dir: string;
  try {
    dir = cleanDir(rawDir);
  } catch {
    throw new NotFoundError("フォルダ");
  }
  if (dir && (await kindAt(db, groupId, dir)) !== "folder") throw new NotFoundError("フォルダ");

  const inDir = (col: AnyColumn) =>
    dir ? and(like(col, `${dir.replace(/[\\%_]/g, "\\$&")}/%`), sql`position('/' in substr(${col}, ${dir.length + 2})) = 0`) : sql`position('/' in ${col}) = 0`;

  const folders = await db
    .select({ path: groupFolders.path })
    .from(groupFolders)
    .where(and(eq(groupFolders.groupId, groupId), inDir(groupFolders.path)));

  // フォルダの中の数（すぐ下にあるもの）
  const counts = new Map<string, number>();
  if (folders.length) {
    const all = await db.execute<{ parent: string; n: number }>(sql`
      select parent, count(*)::int as n from (
        select regexp_replace(path, '/[^/]+$', '') as parent from group_folders where group_id = ${groupId} and path like '%/%'
        union all select regexp_replace(path, '/[^/]+$', '') from group_files where group_id = ${groupId} and path like '%/%'
        union all select regexp_replace(path, '/[^/]+$', '') from documents where group_id = ${groupId} and deleted_at is null and path like '%/%'
      ) x group by parent`);
    for (const r of all.rows) counts.set(r.parent, r.n);
  }

  const open = (t: string) => sql<number>`count(${notes.id}) filter (where ${notes.type} = ${t} and ${notes.status} = 'open')::int`;
  const mds = await db
    .select({
      id: documents.id,
      path: documents.path,
      title: documents.title,
      updatedAt: documents.updatedAt,
      openQuestion: open("question"),
      openFix: open("fix"),
      openHomework: open("homework"),
      noteCount: sql<number>`count(${notes.id}) filter (where ${notes.type} = 'note')::int`,
    })
    .from(documents)
    .leftJoin(notes, and(eq(notes.documentId, documents.id), isNull(notes.deletedAt)))
    .where(and(eq(documents.groupId, groupId), isNull(documents.deletedAt), inDir(documents.path)))
    .groupBy(documents.id);

  const files = await db
    .select({
      path: groupFiles.path,
      sha256: groupFiles.sha256,
      size: blobs.size,
      updatedAt: groupFiles.updatedAt,
      updatedBy: user.name,
    })
    .from(groupFiles)
    .innerJoin(blobs, eq(blobs.sha256, groupFiles.sha256))
    .leftJoin(user, eq(user.id, groupFiles.updatedBy))
    .where(and(eq(groupFiles.groupId, groupId), inDir(groupFiles.path)));

  const entries: TreeEntry[] = [
    ...folders
      .map((f) => ({ kind: "folder" as const, path: f.path, name: baseName(f.path), items: counts.get(f.path) ?? 0 }))
      .sort((a, b) => naturalSort(a.name, b.name)),
    ...[
      ...mds.map((m) => ({ kind: "md" as const, name: baseName(m.path), ...m })),
      ...files.map((f) => ({ kind: "file" as const, name: baseName(f.path), ...f })),
    ].sort((a, b) => naturalSort(a.name, b.name)),
  ];
  return { role, dir, entries };
}

/** 勉強会のツリーにあるフォルダすべて（移動先を選ぶため） */
export async function allFolders(userId: string, groupId: string) {
  await requireRole(db, userId, groupId);
  const rows = await db.select({ path: groupFolders.path }).from(groupFolders).where(eq(groupFolders.groupId, groupId));
  return rows.map((r) => r.path).sort(naturalSort);
}

/* ---------------- フォルダを作る・md を作る ---------------- */

export async function createFolder(userId: string, groupId: string, rawDir: string, rawName: string) {
  const dir = cleanDir(rawDir);
  const path = join(dir, cleanName(rawName));
  return db.transaction(async (tx) => {
    await setActor(tx, userId);
    await requireRole(tx, userId, groupId, ["owner", "editor"]);
    if (dir && (await kindAt(tx, groupId, dir)) !== "folder") throw new NotFoundError("フォルダ");
    if (await kindAt(tx, groupId, path)) throw new ValidationError(`${baseName(path)} はすでにあります`);
    await tx.insert(groupFolders).values({ groupId, path, createdBy: userId });
    return path;
  });
}

async function nextSortOrder(tx: Tx, groupId: string) {
  const [{ maxOrder }] = await tx
    .select({ maxOrder: sql<number>`coalesce(max(${documents.sortOrder}), 0)::int` })
    .from(documents)
    .where(eq(documents.groupId, groupId));
  return maxOrder + 1;
}

/** 空の md を作る（作ったあと修正モードで書く）。名前に .md が無ければ足す */
export async function createMarkdown(userId: string, groupId: string, rawDir: string, rawName: string) {
  const dir = cleanDir(rawDir);
  let name = cleanName(rawName);
  if (!isMarkdown(name)) name += ".md";
  const path = join(dir, name);
  return db.transaction(async (tx) => {
    await setActor(tx, userId);
    await requireRole(tx, userId, groupId, ["owner", "editor"]);
    if (dir && (await kindAt(tx, groupId, dir)) !== "folder") throw new NotFoundError("フォルダ");
    if (await kindAt(tx, groupId, path)) throw new ValidationError(`${name} はすでにあります`);
    const title = name.replace(/\.(md|markdown)$/i, "");
    const content = `# ${title}\n\n`;
    const [d] = await tx
      .insert(documents)
      .values({ groupId, title, path, sortOrder: await nextSortOrder(tx, groupId), createdBy: userId })
      .returning({ id: documents.id });
    await tx.insert(documentVersions).values({ documentId: d.id, versionNo: 1, content, message: "作成", createdBy: userId });
    return d.id;
  });
}

/* ---------------- アップロード ---------------- */

const shaSchema = z.string().regex(/^[0-9a-f]{64}$/);
const relPath = z.string().min(1).max(400);

const planInput = z.object({
  dir: z.string().max(300).default(""),
  items: z
    .array(z.object({ path: relPath, sha256: shaSchema, size: z.number().int().nonnegative() }))
    .min(1)
    .max(2000),
});

export type UploadPlanItem = {
  path: string;
  kind: "md" | "file";
  status: "new" | "replace" | "same" | "blocked";
  /** blocked の理由 */
  reason?: string;
};

function checkUploadSet(items: { path: string; size: number }[]) {
  const lim = fileLimits();
  if (items.length > lim.setFiles) throw new ValidationError(`一度に上げられるのは ${lim.setFiles} 個までです`);
  const total = items.reduce((a, f) => a + f.size, 0);
  if (total > lim.setBytes) throw new ValidationError(`一度に上げられるのは合計 ${lim.setBytes / 1024 / 1024}MB までです`);
  const big = items.find((f) => f.size > (isMarkdown(f.path) ? MAX_DOC_BYTES : lim.fileBytes));
  if (big) throw new ValidationError(`${big.path} が大きすぎます（md は1MB、そのほかは ${lim.fileBytes / 1024 / 1024}MB まで）`);
}

/** 置く場所に、フォルダの上にファイルを置こうとしていないかなど（上げるもの同士も含めて） */
async function blockedReason(
  conn: Db | Tx,
  groupId: string,
  path: string,
  kind: "md" | "file",
  batchPaths: Set<string>,
): Promise<string | undefined> {
  const here = await kindAt(conn, groupId, path);
  if (here === "folder") return "同じ名前のフォルダがあります";
  if (here && here !== kind) return here === "md" ? "同じ名前の md があります" : "同じ名前のファイルがあります";
  for (const a of ancestors(path)) {
    if (batchPaths.has(a)) return `${a} をフォルダとファイルの両方で使っています`;
    const k = await kindAt(conn, groupId, a);
    if (k && k !== "folder") return `${a} はファイルなので、その下には置けません`;
  }
  return undefined;
}

/** アップロード前の確認（新しい・上書き・同じ中身・置けない）と、まだサーバに無いファイル */
export async function planUpload(userId: string, groupId: string, raw: unknown) {
  await requireRole(db, userId, groupId, ["owner", "editor"]);
  const parsed = planInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "入力が正しくありません");
  const dir = cleanDir(parsed.data.dir);
  if (dir && (await kindAt(db, groupId, dir)) !== "folder") throw new NotFoundError("フォルダ");

  const items = parsed.data.items.map((i) => {
    const path = cleanPath(join(dir, i.path));
    if (!isMarkdown(path) && !ruleFor(path)) throw new ValidationError(`受け付けていない種類のファイルです: ${i.path}`);
    return { ...i, path, kind: isMarkdown(path) ? ("md" as const) : ("file" as const) };
  });
  if (new Set(items.map((i) => i.path)).size !== items.length) throw new ValidationError("同じ名前のファイルが重複しています");
  checkUploadSet(items);

  const batch = new Set(items.map((i) => i.path));
  const plan: UploadPlanItem[] = [];
  for (const i of items) {
    const reason = await blockedReason(db, groupId, i.path, i.kind, batch);
    if (reason) {
      plan.push({ path: i.path, kind: i.kind, status: "blocked", reason });
      continue;
    }
    let cur: string | undefined;
    if (i.kind === "md") {
      const [d] = await db
        .select({ content: documentVersions.content })
        .from(documents)
        .innerJoin(
          documentVersions,
          and(eq(documentVersions.documentId, documents.id), eq(documentVersions.versionNo, documents.latestVersion)),
        )
        .where(and(eq(documents.groupId, groupId), eq(documents.path, i.path), isNull(documents.deletedAt)));
      cur = d && sha256(new TextEncoder().encode(d.content));
    } else {
      const [f] = await db
        .select({ sha: groupFiles.sha256 })
        .from(groupFiles)
        .where(and(eq(groupFiles.groupId, groupId), eq(groupFiles.path, i.path)));
      cur = f?.sha;
    }
    plan.push({ path: i.path, kind: i.kind, status: !cur ? "new" : cur === i.sha256 ? "same" : "replace" });
  }
  const missing = await missingBlobs(
    userId,
    groupId,
    items.filter((i) => i.kind === "file").map((i) => i.sha256),
  );
  return { dir, plan, missing };
}

const commitInput = z.object({
  dir: z.string().max(300).default(""),
  files: z.array(z.object({ path: relPath, sha256: shaSchema })).max(2000),
  mds: z.array(z.object({ path: relPath, content: z.string() })).max(500),
});

/**
 * アップロードを反映する（1つのトランザクション）。
 * ファイルは置く・置き換える（履歴に残る）。md は新しい資料、または既存の資料の新しい版になる
 */
export async function commitUpload(userId: string, groupId: string, raw: unknown) {
  const parsed = commitInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "入力が正しくありません");
  const dir = cleanDir(parsed.data.dir);
  const files = parsed.data.files.map((f) => ({ path: cleanPath(join(dir, f.path)), sha256: f.sha256 }));
  const mds = parsed.data.mds.map((m) => ({ path: cleanPath(join(dir, m.path)), content: m.content }));
  for (const f of files) if (isMarkdown(f.path) || !ruleFor(f.path)) throw new ValidationError(`受け付けていない種類のファイルです: ${f.path}`);
  for (const m of mds) {
    if (!isMarkdown(m.path)) throw new ValidationError(`md ではありません: ${m.path}`);
    if (Buffer.byteLength(m.content, "utf8") > MAX_DOC_BYTES) throw new ValidationError(`${m.path} が大きすぎます（1MBまで）`);
  }
  const all = [...files.map((f) => f.path), ...mds.map((m) => m.path)];
  if (all.length === 0) throw new ValidationError("上げるファイルがありません");
  if (new Set(all).size !== all.length) throw new ValidationError("同じ名前のファイルが重複しています");

  return db.transaction(async (tx) => {
    await setActor(tx, userId);
    await requireRole(tx, userId, groupId, ["owner", "editor"]);
    if (dir && (await kindAt(tx, groupId, dir)) !== "folder") throw new NotFoundError("フォルダ");

    const shas = [...new Set(files.map((f) => f.sha256))];
    const sizes = shas.length
      ? new Map(
          (await tx.select({ sha: blobs.sha256, size: blobs.size }).from(blobs).where(inArray(blobs.sha256, shas))).map(
            (r) => [r.sha, r.size],
          ),
        )
      : new Map<string, number>();
    if (sizes.size !== shas.length) throw new ValidationError("送られていないファイルがあります。もう一度アップロードしてください");
    checkUploadSet([
      ...files.map((f) => ({ path: f.path, size: sizes.get(f.sha256) ?? 0 })),
      ...mds.map((m) => ({ path: m.path, size: Buffer.byteLength(m.content, "utf8") })),
    ]);

    const batch = new Set(all);
    const result = { added: 0, replaced: 0, same: 0, documentIds: [] as string[] };
    for (const f of files) {
      const reason = await blockedReason(tx, groupId, f.path, "file", batch);
      if (reason) throw new ValidationError(`${f.path}: ${reason}`);
      await ensureFolders(tx, userId, groupId, f.path);
      const [cur] = await tx
        .select({ sha: groupFiles.sha256 })
        .from(groupFiles)
        .where(and(eq(groupFiles.groupId, groupId), eq(groupFiles.path, f.path)));
      if (cur?.sha === f.sha256) {
        result.same++;
        continue;
      }
      await tx
        .insert(groupFiles)
        .values({ groupId, path: f.path, sha256: f.sha256, updatedBy: userId })
        .onConflictDoUpdate({
          target: [groupFiles.groupId, groupFiles.path],
          set: { sha256: f.sha256, updatedBy: userId, updatedAt: new Date() },
        });
      await tx.insert(groupFileHistory).values({ groupId, path: f.path, sha256: f.sha256, action: "put", userId });
      if (cur) result.replaced++;
      else result.added++;
    }

    for (const m of mds) {
      const reason = await blockedReason(tx, groupId, m.path, "md", batch);
      if (reason) throw new ValidationError(`${m.path}: ${reason}`);
      await ensureFolders(tx, userId, groupId, m.path);
      const [doc] = await tx
        .select({ id: documents.id, latest: documents.latestVersion, content: documentVersions.content })
        .from(documents)
        .innerJoin(
          documentVersions,
          and(eq(documentVersions.documentId, documents.id), eq(documentVersions.versionNo, documents.latestVersion)),
        )
        .where(and(eq(documents.groupId, groupId), eq(documents.path, m.path), isNull(documents.deletedAt)))
        .for("update", { of: documents });
      if (!doc) {
        const [d] = await tx
          .insert(documents)
          .values({
            groupId,
            title: titleFromMarkdown(m.content, m.path),
            path: m.path,
            sortOrder: await nextSortOrder(tx, groupId),
            createdBy: userId,
          })
          .returning({ id: documents.id });
        await tx
          .insert(documentVersions)
          .values({ documentId: d.id, versionNo: 1, content: m.content, message: "アップロード", createdBy: userId });
        result.added++;
        result.documentIds.push(d.id);
      } else if (doc.content === m.content) {
        result.same++;
      } else {
        const next = doc.latest + 1;
        await tx
          .insert(documentVersions)
          .values({ documentId: doc.id, versionNo: next, content: m.content, message: "アップロードで更新", createdBy: userId });
        await tx.update(documents).set({ latestVersion: next, updatedAt: new Date() }).where(eq(documents.id, doc.id));
        result.replaced++;
        result.documentIds.push(doc.id);
      }
    }
    return result;
  });
}

/* ---------------- 名前を変える・移す ---------------- */

type Move = { from: string; to: string };

/** パスの付け替え（フォルダならその下すべて） */
function mapper(moves: Move[]) {
  return (p: string) => {
    for (const m of moves) {
      if (p === m.from) return m.to;
      if (under(p, m.from)) return m.to + p.slice(m.from.length);
    }
    return p;
  };
}

/** 動かすと切れる md の中のリンク（図・ファイル・ほかの md） */
async function brokenLinks(conn: Db | Tx, groupId: string, moves: Move[]) {
  const map = mapper(moves);
  const docs = await conn
    .select({ id: documents.id, title: documents.title, path: documents.path, content: documentVersions.content })
    .from(documents)
    .innerJoin(
      documentVersions,
      and(eq(documentVersions.documentId, documents.id), eq(documentVersions.versionNo, documents.latestVersion)),
    )
    .where(and(eq(documents.groupId, groupId), isNull(documents.deletedAt)));
  const files = await conn.select({ path: groupFiles.path }).from(groupFiles).where(eq(groupFiles.groupId, groupId));
  const before = new Set([...files.map((f) => f.path), ...docs.map((d) => d.path)]);
  const after = new Set([...before].map(map));

  const out: { documentId: string; title: string; path: string; link: string }[] = [];
  for (const d of docs) {
    const newPath = map(d.path);
    for (const href of linkedPaths(d.content)) {
      const old = resolveRelative(d.path, href);
      if (!old || !before.has(old)) continue; // もともと切れているものは数えない
      const now = resolveRelative(newPath, href);
      if (!now || !after.has(now)) out.push({ documentId: d.id, title: d.title, path: newPath, link: href });
    }
  }
  return out;
}

/** 移す先と、切れるリンクの確認（実際には動かさない） */
export async function previewMove(userId: string, groupId: string, rawFrom: string, rawTo: string) {
  await requireRole(db, userId, groupId, ["owner", "editor"]);
  const from = cleanPath(rawFrom);
  const to = cleanPath(rawTo);
  await checkMove(db, groupId, from, to);
  return { from, to, broken: await brokenLinks(db, groupId, [{ from, to }]) };
}

async function checkMove(conn: Db | Tx, groupId: string, from: string, to: string) {
  const k = await kindAt(conn, groupId, from);
  if (!k) throw new NotFoundError("ファイル");
  if (from === to) throw new ValidationError("名前が変わっていません");
  if (k === "folder" && (to === from || under(to, from))) throw new ValidationError("フォルダを自分の中には移せません");
  if (k === "md" && !isMarkdown(to)) throw new ValidationError("md の名前は .md で終わるようにしてください");
  if (k === "file" && (isMarkdown(to) || !ruleFor(to))) throw new ValidationError("拡張子は変えられません（受け付けていない種類になります）");
  if (k === "file" && ruleFor(to)?.mime !== ruleFor(from)?.mime) throw new ValidationError("拡張子は変えられません");
  if (await kindAt(conn, groupId, to)) throw new ValidationError(`${to} はすでにあります`);
  const parent = dirOf(to);
  if (parent && (await kindAt(conn, groupId, parent)) !== "folder")
    throw new ValidationError(`移す先のフォルダ ${parent} がありません`);
  return k;
}

/** 名前を変える・別のフォルダへ移す。md の中のリンクは書き換えない */
export async function movePath(userId: string, groupId: string, rawFrom: string, rawTo: string) {
  const from = cleanPath(rawFrom);
  const to = cleanPath(rawTo);
  return db.transaction(async (tx) => {
    await setActor(tx, userId);
    await requireRole(tx, userId, groupId, ["owner", "editor"]);
    const k = await checkMove(tx, groupId, from, to);
    const esc = from.replace(/[\\%_]/g, "\\$&");
    const pathOf = (col: AnyColumn) => (k === "folder" ? or(eq(col, from), like(col, `${esc}/%`)) : eq(col, from));
    const newPath = (col: unknown) => sql`${to} || substr(${col}, ${from.length + 1})`;

    if (k === "folder") {
      await tx
        .update(groupFolders)
        .set({ path: newPath(groupFolders.path) })
        .where(and(eq(groupFolders.groupId, groupId), pathOf(groupFolders.path)));
    }
    if (k !== "file") {
      await tx
        .update(documents)
        .set({ path: newPath(documents.path) })
        .where(and(eq(documents.groupId, groupId), isNull(documents.deletedAt), pathOf(documents.path)));
    }
    if (k !== "md") {
      const moved = await tx
        .update(groupFiles)
        .set({ path: newPath(groupFiles.path), updatedBy: userId, updatedAt: new Date() })
        .where(and(eq(groupFiles.groupId, groupId), pathOf(groupFiles.path)))
        .returning({ path: groupFiles.path, sha256: groupFiles.sha256 });
      if (moved.length) {
        const back = (p: string) => from + p.slice(to.length);
        await tx.insert(groupFileHistory).values(
          moved.flatMap((m) => [
            { groupId, path: back(m.path), sha256: null, action: "move" as const, fromPath: null, userId },
            { groupId, path: m.path, sha256: m.sha256, action: "move" as const, fromPath: back(m.path), userId },
          ]),
        );
      }
    }
    return { kind: k, to };
  });
}

/* ---------------- 消す ---------------- */

/** ファイル・フォルダを消す（ファイルは履歴から戻せる）。中に md があるフォルダは消さない。md は資料のゴミ箱へ（別の操作） */
export async function deletePath(userId: string, groupId: string, rawPath: string) {
  const path = cleanPath(rawPath);
  return db.transaction(async (tx) => {
    await setActor(tx, userId);
    await requireRole(tx, userId, groupId, ["owner", "editor"]);
    const k = await kindAt(tx, groupId, path);
    if (!k) throw new NotFoundError("ファイル");
    if (k === "md") throw new ValidationError("md は資料のページの「ゴミ箱へ」から消してください");
    const esc = path.replace(/[\\%_]/g, "\\$&");
    if (k === "folder") {
      const [md] = await tx
        .select({ path: documents.path })
        .from(documents)
        .where(and(eq(documents.groupId, groupId), isNull(documents.deletedAt), like(documents.path, `${esc}/%`)))
        .limit(1);
      if (md) throw new ValidationError(`このフォルダには md（${md.path}）があります。先に md を移すかゴミ箱に入れてください`);
    }
    const removed = await tx
      .delete(groupFiles)
      .where(
        and(
          eq(groupFiles.groupId, groupId),
          k === "folder" ? like(groupFiles.path, `${esc}/%`) : eq(groupFiles.path, path),
        ),
      )
      .returning({ path: groupFiles.path });
    if (removed.length)
      await tx
        .insert(groupFileHistory)
        .values(removed.map((r) => ({ groupId, path: r.path, sha256: null, action: "delete" as const, userId })));
    if (k === "folder")
      await tx
        .delete(groupFolders)
        .where(and(eq(groupFolders.groupId, groupId), or(eq(groupFolders.path, path), like(groupFolders.path, `${esc}/%`))));
    return { kind: k, files: removed.length };
  });
}

/* ---------------- 履歴 ---------------- */

/** ファイルの履歴（新しい順） */
export async function fileHistory(userId: string, groupId: string, rawPath: string) {
  const role = await requireRole(db, userId, groupId);
  const path = cleanPath(rawPath);
  const rows = await db
    .select({
      id: groupFileHistory.id,
      sha256: groupFileHistory.sha256,
      action: groupFileHistory.action,
      fromPath: groupFileHistory.fromPath,
      at: groupFileHistory.at,
      userName: user.name,
      size: blobs.size,
    })
    .from(groupFileHistory)
    .leftJoin(user, eq(user.id, groupFileHistory.userId))
    .leftJoin(blobs, eq(blobs.sha256, groupFileHistory.sha256))
    .where(and(eq(groupFileHistory.groupId, groupId), eq(groupFileHistory.path, path)))
    .orderBy(sql`${groupFileHistory.id} desc`)
    .limit(200);
  const [cur] = await db
    .select({ sha: groupFiles.sha256 })
    .from(groupFiles)
    .where(and(eq(groupFiles.groupId, groupId), eq(groupFiles.path, path)));
  if (rows.length === 0 && !cur) throw new NotFoundError("ファイル");
  return { role, path, current: cur?.sha ?? null, rows };
}

/** 履歴にある中身に戻す（消したファイルも戻せる）。新しい「置いた」として記録する */
export async function restoreFile(userId: string, groupId: string, rawPath: string, sha: string) {
  const path = cleanPath(rawPath);
  if (!shaSchema.safeParse(sha).success) throw new ValidationError("指定が正しくありません");
  return db.transaction(async (tx) => {
    await setActor(tx, userId);
    await requireRole(tx, userId, groupId, ["owner", "editor"]);
    const [h] = await tx
      .select({ id: groupFileHistory.id })
      .from(groupFileHistory)
      .where(and(eq(groupFileHistory.groupId, groupId), eq(groupFileHistory.path, path), eq(groupFileHistory.sha256, sha)))
      .limit(1);
    if (!h) throw new NotFoundError("履歴");
    const k = await kindAt(tx, groupId, path);
    if (k && k !== "file") throw new ValidationError(`${path} には今は${k === "md" ? " md" : "フォルダ"}があります`);
    await ensureFolders(tx, userId, groupId, path);
    await tx
      .insert(groupFiles)
      .values({ groupId, path, sha256: sha, updatedBy: userId })
      .onConflictDoUpdate({ target: [groupFiles.groupId, groupFiles.path], set: { sha256: sha, updatedBy: userId, updatedAt: new Date() } });
    await tx.insert(groupFileHistory).values({ groupId, path, sha256: sha, action: "put", userId });
  });
}

export { dirOf, baseName, join as joinPath };
