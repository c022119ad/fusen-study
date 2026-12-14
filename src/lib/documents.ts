import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type Db, type Tx } from "@/db";
import { documentVersions, documents, notes } from "@/db/schema";
import { requireRole, setActor } from "./authz";
import { ensureFolders, kindAt } from "./tree";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import { MAX_DOC_BYTES } from "./markdown";

/** md一覧（付箋の件数つき） */
export async function listDocuments(userId: string, groupId: string) {
  await requireRole(db, userId, groupId);

  const open = (t: string) =>
    sql<number>`count(${notes.id}) filter (where ${notes.type} = ${t} and ${notes.status} = 'open')::int`;

  return db
    .select({
      id: documents.id,
      title: documents.title,
      path: documents.path,
      latestVersion: documents.latestVersion,
      updatedAt: documents.updatedAt,
      openQuestion: open("question"),
      openFix: open("fix"),
      noteCount: sql<number>`count(${notes.id}) filter (where ${notes.type} = 'note')::int`,
      openHomework: open("homework"),
    })
    .from(documents)
    .leftJoin(notes, and(eq(notes.documentId, documents.id), isNull(notes.deletedAt)))
    .where(and(eq(documents.groupId, groupId), isNull(documents.deletedAt)))
    .groupBy(documents.id)
    .orderBy(asc(documents.sortOrder), asc(documents.createdAt));
}

/** 最新版の本文つきでドキュメントを取得する */
export async function getDocument(userId: string, documentId: string) {
  const [row] = await db
    .select({
      id: documents.id,
      groupId: documents.groupId,
      title: documents.title,
      latestVersion: documents.latestVersion,
      updatedAt: documents.updatedAt,
      path: documents.path,
      content: documentVersions.content,
    })
    .from(documents)
    .innerJoin(
      documentVersions,
      and(
        eq(documentVersions.documentId, documents.id),
        eq(documentVersions.versionNo, documents.latestVersion),
      ),
    )
    .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)));
  if (!row) throw new NotFoundError("ドキュメント");
  const role = await requireRole(db, userId, row.groupId);
  return { doc: row, role };
}

/** 本文を保存して新しい版を作る（修正モード）。権限確認と上書き防止もここで行う */
export async function saveDocument(
  userId: string,
  documentId: string,
  baseVersion: number,
  content: string,
  message: string,
  resolvedNoteIds: string[] = [],
  title?: string,
) {
  if (Buffer.byteLength(content, "utf8") > MAX_DOC_BYTES)
    throw new ValidationError("本文が大きすぎます（1MBまで）");
  const newTitle = title?.trim();
  if (title !== undefined && !newTitle) throw new ValidationError("タイトルを入力してください");
  if (newTitle && newTitle.length > 200) throw new ValidationError("タイトルは200文字以内にしてください");
  if (message.length > 500) throw new ValidationError("変更内容のメモは500文字以内にしてください");
  if (!resolvedNoteIds.every((id) => z.uuid().safeParse(id).success)) throw new ValidationError("付箋の指定が正しくありません");

  return db.transaction(async (tx) => {
    await setActor(tx, userId);

    const [doc] = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
      .for("update");
    if (!doc) throw new NotFoundError("ドキュメント");

    await requireRole(tx, userId, doc.groupId, ["owner", "editor"]);
    if (doc.latestVersion !== baseVersion) throw new ConflictError(doc.latestVersion);

    const next = doc.latestVersion + 1;
    await tx.insert(documentVersions).values({
      documentId,
      versionNo: next,
      content,
      message: message.trim(),
      createdBy: userId,
    });
    await tx
      .update(documents)
      .set({ latestVersion: next, updatedAt: new Date(), ...(newTitle ? { title: newTitle } : {}) })
      .where(eq(documents.id, documentId));

    if (resolvedNoteIds.length > 0) {
      await tx
        .update(notes)
        .set({ status: "done", resolvedVersion: next, updatedAt: new Date() })
        .where(
          and(
            inArray(notes.id, resolvedNoteIds),
            eq(notes.documentId, documentId),
            eq(notes.type, "fix"),
          ),
        );
    }
    return next;
  });
}

/* ------------------------------------------------------------------ */
/* 削除（ゴミ箱）。owner だけ。行は消さず deleted_at を入れるだけなので復元できる */
/* ------------------------------------------------------------------ */

async function ownerDocument(conn: Db | Tx, userId: string, documentId: string, trashed: boolean) {
  if (!z.uuid().safeParse(documentId).success) throw new NotFoundError("ドキュメント");
  const [d] = await conn
    .select({ id: documents.id, groupId: documents.groupId, title: documents.title, path: documents.path, deletedAt: documents.deletedAt })
    .from(documents)
    .where(
      and(eq(documents.id, documentId), trashed ? isNotNull(documents.deletedAt) : isNull(documents.deletedAt)),
    );
  if (!d) throw new NotFoundError("ドキュメント");
  await requireRole(conn, userId, d.groupId, ["owner"]);
  return d;
}

/** 削除の確認画面に出す内容 */
export async function getDeleteSummary(userId: string, documentId: string) {
  const d = await ownerDocument(db, userId, documentId, false);
  const [c] = await db
    .select({
      notes: sql<number>`(select count(*)::int from ${notes} n where n.document_id = "documents"."id" and n.deleted_at is null)`,
      versions: documents.latestVersion,
    })
    .from(documents)
    .where(eq(documents.id, documentId));
  return { ...d, noteCount: c.notes, versionCount: c.versions };
}

/** ゴミ箱へ移す。確認のため、タイトルが一致しないと削除しない */
export async function trashDocument(userId: string, documentId: string, confirmTitle: string) {
  return db.transaction(async (tx) => {
    await setActor(tx, userId);
    const d = await ownerDocument(tx, userId, documentId, false);
    if (confirmTitle.trim() !== d.title.trim()) throw new ValidationError("タイトルが一致しません");
    await tx.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, documentId));
    return d.path;
  });
}

/** ゴミ箱から元に戻す */
export async function restoreDocument(userId: string, documentId: string) {
  await db.transaction(async (tx) => {
    await setActor(tx, userId);
    const doc = await ownerDocument(tx, userId, documentId, true);
    // ごみ箱に入れているあいだに、同じ場所に別の md が置かれていたら戻せない
    const [taken] = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.groupId, doc.groupId), eq(documents.path, doc.path), isNull(documents.deletedAt)));
    if (taken) throw new ValidationError(`${doc.path} にはすでに別の md があります。先にそちらの名前を変えてください`);
    const here = await kindAt(tx, doc.groupId, doc.path);
    if (here) throw new ValidationError(`${doc.path} には今は${here === "folder" ? "フォルダ" : "ファイル"}があります。先にそちらの名前を変えてください`);
    // 入っていたフォルダが消されていたら作り直す
    await ensureFolders(tx, userId, doc.groupId, doc.path);
    await tx.update(documents).set({ deletedAt: null }).where(eq(documents.id, documentId));
  });
}

/** ゴミ箱の中身 */
export async function listTrashedDocuments(userId: string, groupId: string) {
  await requireRole(db, userId, groupId, ["owner"]);
  return db
    .select({
      id: documents.id,
      title: documents.title,
      deletedAt: documents.deletedAt,
      latestVersion: documents.latestVersion,
      noteCount: sql<number>`(select count(*)::int from ${notes} n where n.document_id = "documents"."id" and n.deleted_at is null)`,
    })
    .from(documents)
    .where(and(eq(documents.groupId, groupId), isNotNull(documents.deletedAt)))
    .orderBy(desc(documents.deletedAt));
}

export async function countTrashedDocuments(groupId: string) {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(documents)
    .where(and(eq(documents.groupId, groupId), isNotNull(documents.deletedAt)));
  return r.n;
}

/* ------------------------------------------------------------------ */
/* 版履歴                                                               */
/* ------------------------------------------------------------------ */

/** 版の一覧（新しい順）。メンバーなら誰でも見られる */
export async function listVersions(userId: string, documentId: string) {
  const { doc, role } = await getDocument(userId, documentId);
  const rows = await db
    .select({
      versionNo: documentVersions.versionNo,
      message: documentVersions.message,
      createdAt: documentVersions.createdAt,
      authorName: sql<string>`(select u.name from "user" u where u.id = ${documentVersions.createdBy})`,
    })
    .from(documentVersions)
    .where(eq(documentVersions.documentId, documentId))
    .orderBy(desc(documentVersions.versionNo));
  return { doc, role, versions: rows };
}

/** 特定の版の本文 */
export async function getVersionContent(userId: string, documentId: string, versionNo: number) {
  await getDocument(userId, documentId);
  if (!Number.isInteger(versionNo) || versionNo < 1) throw new NotFoundError("版");
  const [v] = await db
    .select({ content: documentVersions.content })
    .from(documentVersions)
    .where(and(eq(documentVersions.documentId, documentId), eq(documentVersions.versionNo, versionNo)));
  if (!v) throw new NotFoundError("版");
  return v.content;
}

/** 過去の版の内容で新しい版を作る（元に戻す）。過去の版自体は消さない */
export async function restoreVersion(userId: string, documentId: string, versionNo: number, baseVersion: number) {
  const content = await getVersionContent(userId, documentId, versionNo);
  return saveDocument(userId, documentId, baseVersion, content, `版${versionNo}に戻す`);
}
