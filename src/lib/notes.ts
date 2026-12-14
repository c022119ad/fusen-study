import "server-only";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { db, type Db, type Tx } from "@/db";
import { documents, notes, replies, user } from "@/db/schema";
import { requireRole, setActor } from "./authz";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { LIMITS, type NoteView } from "./note-types";

/** ドキュメントの勉強会を確認し、ユーザの役割を返す */
async function roleForDocument(conn: Db | Tx, userId: string, documentId: string) {
  const [d] = await conn
    .select({ groupId: documents.groupId, latestVersion: documents.latestVersion })
    .from(documents)
    .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)));
  if (!d) throw new NotFoundError("ドキュメント");
  const role = await requireRole(conn, userId, d.groupId);
  return { ...d, role };
}

/** 付箋と、その付箋に対する役割をまとめて取る */
async function noteContext(tx: Tx, userId: string, noteId: string) {
  if (!z.uuid().safeParse(noteId).success) throw new NotFoundError("付箋");
  const [n] = await tx
    .select({ id: notes.id, userId: notes.userId, type: notes.type, documentId: notes.documentId })
    .from(notes)
    .where(and(eq(notes.id, noteId), isNull(notes.deletedAt)))
    .for("update");
  if (!n) throw new NotFoundError("付箋");
  const { role } = await roleForDocument(tx, userId, n.documentId);
  return { note: n, role };
}

/** 付箋の一覧。mode が me なら自分の付箋だけ */
export async function listNotes(userId: string, documentId: string, mode: "me" | "all"): Promise<NoteView[]> {
  await roleForDocument(db, userId, documentId);
  const rows = await db
    .select({
      id: notes.id,
      userId: notes.userId,
      authorName: user.name,
      type: notes.type,
      status: notes.status,
      body: notes.body,
      exact: notes.exact,
      prefix: notes.prefix,
      suffix: notes.suffix,
      headingPath: notes.headingPath,
      versionNo: notes.versionNo,
      createdAt: notes.createdAt,
    })
    .from(notes)
    .innerJoin(user, eq(user.id, notes.userId))
    .where(
      and(
        eq(notes.documentId, documentId),
        isNull(notes.deletedAt),
        mode === "me" ? eq(notes.userId, userId) : undefined,
      ),
    )
    .orderBy(asc(notes.createdAt));

  // 返信をまとめて取る（付箋ごとに古い順）
  const ids = rows.map((r) => r.id);
  const replyRows = ids.length
    ? await db
        .select({
          id: replies.id,
          noteId: replies.noteId,
          userId: replies.userId,
          authorName: user.name,
          body: replies.body,
          createdAt: replies.createdAt,
        })
        .from(replies)
        .innerJoin(user, eq(user.id, replies.userId))
        .where(and(inArray(replies.noteId, ids), isNull(replies.deletedAt)))
        .orderBy(asc(replies.createdAt))
    : [];
  const byNote = new Map<string, NoteView["replies"]>();
  for (const r of replyRows) {
    const list = byNote.get(r.noteId) ?? [];
    list.push({
      id: r.id,
      userId: r.userId,
      authorName: r.authorName,
      body: r.body,
      createdAt: r.createdAt.toISOString(),
      mine: r.userId === userId,
    });
    byNote.set(r.noteId, list);
  }

  return rows.map((r) => ({
    ...r,
    createdAt: r.createdAt.toISOString(),
    mine: r.userId === userId,
    replies: byNote.get(r.id) ?? [],
  }));
}

const kind = z.enum(["question", "fix", "note", "homework"]);
const body = z
  .string()
  .trim()
  .min(1, "内容を入力してください")
  .max(LIMITS.body, `内容は${LIMITS.body}文字以内にしてください`);

export const createNoteInput = z.object({
  documentId: z.uuid(),
  versionNo: z.number().int().positive(),
  type: kind,
  body,
  exact: z.string().min(1, "本文を選択してください").max(LIMITS.exact, `選択範囲が長すぎます（${LIMITS.exact}文字まで）`),
  prefix: z.string().max(LIMITS.context),
  suffix: z.string().max(LIMITS.context),
  headingPath: z.array(z.string().max(200)).max(6),
});

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw new ValidationError(r.error.issues[0]?.message ?? "入力が正しくありません");
  return r.data;
}

export async function createNote(userId: string, input: unknown) {
  const v = parse(createNoteInput, input);
  return db.transaction(async (tx) => {
    await setActor(tx, userId);
    const d = await roleForDocument(tx, userId, v.documentId);
    if (v.versionNo > d.latestVersion) throw new ValidationError("版が正しくありません。ページを読み込み直してください");
    const [n] = await tx
      .insert(notes)
      .values({ ...v, userId })
      .returning({ id: notes.id });
    return n.id;
  });
}

/** 本文と種類の編集。本人だけ */
export async function updateNote(userId: string, noteId: string, input: unknown) {
  const v = parse(z.object({ body, type: kind }), input);
  await db.transaction(async (tx) => {
    await setActor(tx, userId);
    const { note } = await noteContext(tx, userId, noteId);
    if (note.userId !== userId) throw new ForbiddenError();
    await tx
      .update(notes)
      .set({ body: v.body, type: v.type, ...(v.type !== note.type ? { status: "open" as const } : {}), updatedAt: new Date() })
      .where(eq(notes.id, noteId));
  });
}

/**
 * 種類だけを変える（疑問 → 宿題 など）。勉強会のメンバーなら誰でも（勉強会中に進行役が操作する想定）。
 * 種類が変わると、ステータスは「未〜」に戻す（解決済みの疑問を宿題にしたら、宿題は未完了から始まる）
 */
export async function setNoteType(userId: string, noteId: string, type: unknown) {
  const t = parse(kind, type);
  await db.transaction(async (tx) => {
    await setActor(tx, userId);
    const { note } = await noteContext(tx, userId, noteId);
    if (note.type === t) return;
    await tx.update(notes).set({ type: t, status: "open", updatedAt: new Date() }).where(eq(notes.id, noteId));
  });
}

/** ゴミ箱へ移す（論理削除）。本人か owner */
export async function trashNote(userId: string, noteId: string) {
  await db.transaction(async (tx) => {
    await setActor(tx, userId);
    const { note, role } = await noteContext(tx, userId, noteId);
    if (note.userId !== userId && role !== "owner") throw new ForbiddenError();
    await tx.update(notes).set({ deletedAt: new Date() }).where(eq(notes.id, noteId));
  });
}

/** ステータス変更。勉強会のメンバーなら誰でも（勉強会中に進行役が操作する想定） */
export async function setNoteStatus(userId: string, noteId: string, status: unknown) {
  const s = parse(z.enum(["open", "done"]), status);
  await db.transaction(async (tx) => {
    await setActor(tx, userId);
    const { note } = await noteContext(tx, userId, noteId);
    if (note.type === "note") throw new ValidationError("補足にはステータスがありません");
    await tx.update(notes).set({ status: s, updatedAt: new Date() }).where(eq(notes.id, noteId));
  });
}

/* ------------------------------------------------------------------ */
/* 返信                                                                 */
/* ------------------------------------------------------------------ */

/** 返信する。勉強会のメンバーなら誰でも。resolve を付けると付箋を解決済み（反映済み）にする */
export async function createReply(userId: string, noteId: string, input: unknown) {
  const v = parse(z.object({ body, resolve: z.boolean().default(false) }), input);
  await db.transaction(async (tx) => {
    await setActor(tx, userId);
    const { note } = await noteContext(tx, userId, noteId);
    await tx.insert(replies).values({ noteId, userId, body: v.body });
    if (v.resolve && note.type !== "note") {
      await tx.update(notes).set({ status: "done", updatedAt: new Date() }).where(eq(notes.id, noteId));
    }
  });
}

/** 返信と、その返信に対する役割をまとめて取る */
async function replyContext(tx: Tx, userId: string, replyId: string) {
  if (!z.uuid().safeParse(replyId).success) throw new NotFoundError("返信");
  const [r] = await tx
    .select({ id: replies.id, userId: replies.userId, noteId: replies.noteId })
    .from(replies)
    .innerJoin(notes, eq(notes.id, replies.noteId))
    .where(and(eq(replies.id, replyId), isNull(replies.deletedAt), isNull(notes.deletedAt)))
    .for("update", { of: replies });
  if (!r) throw new NotFoundError("返信");
  const { role } = await noteContext(tx, userId, r.noteId);
  return { reply: r, role };
}

/** 返信の編集。本人だけ */
export async function updateReply(userId: string, replyId: string, input: unknown) {
  const v = parse(z.object({ body }), input);
  await db.transaction(async (tx) => {
    await setActor(tx, userId);
    const { reply } = await replyContext(tx, userId, replyId);
    if (reply.userId !== userId) throw new ForbiddenError();
    await tx.update(replies).set({ body: v.body }).where(eq(replies.id, replyId));
  });
}

/** 返信の削除（論理削除）。本人か owner */
export async function trashReply(userId: string, replyId: string) {
  await db.transaction(async (tx) => {
    await setActor(tx, userId);
    const { reply, role } = await replyContext(tx, userId, replyId);
    if (reply.userId !== userId && role !== "owner") throw new ForbiddenError();
    await tx.update(replies).set({ deletedAt: new Date() }).where(eq(replies.id, replyId));
  });
}
