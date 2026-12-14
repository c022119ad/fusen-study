"use server";

import { requireUser } from "@/lib/authz";
import { AppError } from "@/lib/errors";
import {
  createNote,
  createReply,
  setNoteStatus,
  setNoteType,
  trashNote,
  trashReply,
  updateNote,
  updateReply,
} from "@/lib/notes";

export type ActionResult = { error?: string };

async function run(fn: (userId: string) => Promise<unknown>): Promise<ActionResult> {
  try {
    const user = await requireUser();
    await fn(user.id);
    return {};
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    console.error(e);
    return { error: "保存できませんでした。時間をおいてもう一度試してください" };
  }
}

export async function createNoteAction(input: unknown) {
  return run((uid) => createNote(uid, input));
}

export async function updateNoteAction(noteId: string, input: unknown) {
  return run((uid) => updateNote(uid, noteId, input));
}

export async function trashNoteAction(noteId: string) {
  return run((uid) => trashNote(uid, noteId));
}

export async function setNoteTypeAction(noteId: string, type: string) {
  return run((uid) => setNoteType(uid, noteId, type));
}

export async function setNoteStatusAction(noteId: string, status: "open" | "done") {
  return run((uid) => setNoteStatus(uid, noteId, status));
}

export async function createReplyAction(noteId: string, input: unknown) {
  return run((uid) => createReply(uid, noteId, input));
}

export async function updateReplyAction(replyId: string, input: unknown) {
  return run((uid) => updateReply(uid, replyId, input));
}

export async function trashReplyAction(replyId: string) {
  return run((uid) => trashReply(uid, replyId));
}
