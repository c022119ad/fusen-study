"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/authz";
import { restoreDocument, restoreVersion, saveDocument, trashDocument } from "@/lib/documents";
import { AppError, ConflictError } from "@/lib/errors";
import {
  commitUpload,
  createFolder,
  createMarkdown,
  deletePath,
  movePath,
  planUpload,
  previewMove,
  restoreFile,
} from "@/lib/tree";
import { createGroup, joinGroup, setMemberRole } from "@/lib/groups";
import { updateDisplayName } from "@/lib/users";

export type FormState = { error?: string } | undefined;

/** 想定内のエラーは画面に出す文に、想定外のものは汎用の文にする */
function toMessage(e: unknown, fallback = "処理に失敗しました。時間をおいてもう一度試してください") {
  if (e instanceof AppError) return e.message;
  console.error(e);
  return fallback;
}

/* ---------------- 自分 ---------------- */

/** 表示名を変える（ログインは Cloudflare の認証なので、ここで変えられるのは表示名だけ） */
export async function updateProfileAction(_: { error?: string; ok?: string } | undefined, fd: FormData) {
  try {
    const user = await requireUser();
    await updateDisplayName(user.id, String(fd.get("name") ?? ""));
    revalidatePath("/", "layout");
    return { ok: "保存しました" };
  } catch (e) {
    return { error: toMessage(e) };
  }
}

/* ---------------- 勉強会 ---------------- */

/** 勉強会に参加する（勉強会の一覧の「参加する」） */
export async function joinGroupAction(groupId: string) {
  const user = await requireUser();
  await joinGroup(user.id, groupId);
  redirect(`/groups/${groupId}`);
}

export async function createGroupAction(_: FormState, fd: FormData): Promise<FormState> {
  let groupId: string;
  try {
    const user = await requireUser();
    groupId = await createGroup(user.id, String(fd.get("name") ?? ""));
  } catch (e) {
    return { error: toMessage(e) };
  }
  redirect(`/groups/${groupId}`);
}

export async function setMemberRoleAction(
  groupId: string,
  targetUserId: string,
  role: "owner" | "editor" | "member",
): Promise<FormState> {
  let selfDemoted = false;
  try {
    const user = await requireUser();
    ({ selfDemoted } = await setMemberRole(user.id, groupId, targetUserId, role));
  } catch (e) {
    return { error: toMessage(e) };
  }
  // 自分が owner を降りたら、この画面はもう開けないので md一覧へ
  if (selfDemoted) redirect(`/groups/${groupId}`);
  revalidatePath(`/groups/${groupId}/settings`);
  revalidatePath(`/groups/${groupId}`);
}

/* ---------------- ドキュメント ---------------- */

/* ---------------- 勉強会のツリー ---------------- */

type Ok<T> = ({ ok: true } & T) | { ok: false; error: string };
async function run<T extends object>(groupId: string, f: (userId: string) => Promise<T>): Promise<Ok<T>> {
  try {
    const user = await requireUser();
    const r = await f(user.id);
    revalidatePath(`/groups/${groupId}`, "layout");
    return { ok: true, ...r };
  } catch (e) {
    return { ok: false, error: toMessage(e) };
  }
}

/** フォルダを作る */
export async function createFolderAction(groupId: string, dir: string, name: string) {
  return run(groupId, async (u) => ({ path: await createFolder(u, groupId, dir, name) }));
}

/** 空の md を作って、修正モードを開く */
export async function createMarkdownAction(groupId: string, dir: string, name: string) {
  const r = await run(groupId, async (u) => ({ id: await createMarkdown(u, groupId, dir, name) }));
  if (!r.ok) return r;
  redirect(`/groups/${groupId}/docs/${r.id}/edit`);
}

/** アップロード前の確認 */
export async function planUploadAction(groupId: string, input: unknown) {
  try {
    const user = await requireUser();
    return { ok: true as const, ...(await planUpload(user.id, groupId, input)) };
  } catch (e) {
    return { ok: false as const, error: toMessage(e) };
  }
}

/** アップロードを反映する */
export async function commitUploadAction(groupId: string, input: unknown) {
  return run(groupId, (u) => commitUpload(u, groupId, input));
}

/** 名前を変える・移す前の確認（切れるリンク） */
export async function previewMoveAction(groupId: string, from: string, to: string) {
  try {
    const user = await requireUser();
    return { ok: true as const, ...(await previewMove(user.id, groupId, from, to)) };
  } catch (e) {
    return { ok: false as const, error: toMessage(e) };
  }
}

export async function movePathAction(groupId: string, from: string, to: string) {
  return run(groupId, (u) => movePath(u, groupId, from, to));
}

export async function deletePathAction(groupId: string, path: string) {
  return run(groupId, (u) => deletePath(u, groupId, path));
}

/** 履歴にある中身に戻す */
export async function restoreFileAction(groupId: string, path: string, sha: string) {
  return run(groupId, async (u) => {
    await restoreFile(u, groupId, path, sha);
    return {};
  });
}

export async function trashDocumentAction(
  groupId: string,
  documentId: string,
  _: FormState,
  fd: FormData,
): Promise<FormState> {
  let path: string;
  try {
    const user = await requireUser();
    path = await trashDocument(user.id, documentId, String(fd.get("confirmTitle") ?? ""));
  } catch (e) {
    return { error: toMessage(e) };
  }
  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  redirect(`/groups/${groupId}?trashed=1${dir ? `&dir=${encodeURIComponent(dir)}` : ""}`);
}

export async function restoreDocumentAction(groupId: string, documentId: string) {
  const user = await requireUser();
  await restoreDocument(user.id, documentId);
  revalidatePath(`/groups/${groupId}`);
  revalidatePath(`/groups/${groupId}/trash`);
}

/* ---------------- 修正モード ---------------- */

export type SaveResult = { error?: string; conflict?: number };

export async function saveDocumentAction(
  groupId: string,
  documentId: string,
  input: { baseVersion: number; content: string; message: string; title: string; resolvedNoteIds: string[] },
): Promise<SaveResult> {
  try {
    const user = await requireUser();
    await saveDocument(
      user.id,
      documentId,
      input.baseVersion,
      String(input.content ?? ""),
      String(input.message ?? ""),
      Array.isArray(input.resolvedNoteIds) ? input.resolvedNoteIds.map(String) : [],
      String(input.title ?? ""),
    );
  } catch (e) {
    if (e instanceof ConflictError) return { error: e.message, conflict: e.latestVersion };
    return { error: toMessage(e) };
  }
  revalidatePath(`/groups/${groupId}`);
  redirect(`/groups/${groupId}/docs/${documentId}`);
}

export async function restoreVersionAction(
  groupId: string,
  documentId: string,
  versionNo: number,
  baseVersion: number,
): Promise<FormState> {
  try {
    const user = await requireUser();
    await restoreVersion(user.id, documentId, versionNo, baseVersion);
  } catch (e) {
    return { error: toMessage(e) };
  }
  revalidatePath(`/groups/${groupId}`);
  redirect(`/groups/${groupId}/docs/${documentId}`);
}
