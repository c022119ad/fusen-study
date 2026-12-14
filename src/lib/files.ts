import "server-only";
import { createHash } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { blobs, documents, groupFileHistory, groupFiles } from "@/db/schema";
import { requireRole } from "./authz";
import { NotFoundError, ValidationError } from "./errors";
import { DEFAULT_LIMITS, extOf, normalizePath, ruleFor, type FileKind } from "./file-rules";

const MB = 1024 * 1024;
const envInt = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** 大きさの上限（.env の MAX_FILE_MB、MAX_SET_MB、MAX_SET_FILES で変えられる） */
export function fileLimits() {
  return {
    fileBytes: envInt("MAX_FILE_MB", DEFAULT_LIMITS.fileBytes / MB) * MB,
    setBytes: envInt("MAX_SET_MB", DEFAULT_LIMITS.setBytes / MB) * MB,
    setFiles: envInt("MAX_SET_FILES", DEFAULT_LIMITS.setFiles),
  };
}

export function sha256(data: Uint8Array) {
  return createHash("sha256").update(data).digest("hex");
}

const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

function isUtf8Text(b: Uint8Array) {
  if (b.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(b);
    return true;
  } catch {
    return false;
  }
}

/** ファイルの先頭のバイトで中身を確かめる（拡張子の偽装を防ぐ） */
export function sniffOk(path: string, b: Uint8Array): boolean {
  switch (extOf(path)) {
    case "png":
      return startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "jpg":
    case "jpeg":
      return startsWith(b, [0xff, 0xd8, 0xff]);
    case "gif":
      return startsWith(b, ascii("GIF87a")) || startsWith(b, ascii("GIF89a"));
    case "webp":
      return startsWith(b, ascii("RIFF")) && startsWith(b, ascii("WEBP"), 8);
    case "pdf":
      return startsWith(b, ascii("%PDF-"));
    case "xlsx":
      return startsWith(b, [0x50, 0x4b, 0x03, 0x04]);
    case "svg": {
      if (!isUtf8Text(b)) return false;
      const head = new TextDecoder().decode(b.subarray(0, 4096)).toLowerCase();
      return head.includes("<svg");
    }
    case "csv":
    case "tsv":
    case "txt":
    case "json":
    case "ipynb":
    case "py":
      return isUtf8Text(b);
    default:
      return false;
  }
}

/** パスと中身を確かめる。問題があれば理由を投げる */
export function checkFile(rawPath: string, data: Uint8Array) {
  const path = normalizePath(rawPath);
  if (!path) throw new ValidationError(`ファイル名が正しくありません: ${rawPath}`);
  const rule = ruleFor(path);
  if (!rule) throw new ValidationError(`受け付けていない種類のファイルです: ${path}`);
  if (data.byteLength > fileLimits().fileBytes)
    throw new ValidationError(`${path} が大きすぎます（1ファイル ${fileLimits().fileBytes / MB}MB まで）`);
  if (!sniffOk(path, data)) throw new ValidationError(`${path} の中身が拡張子と合いません`);
  return { path, mime: rule.mime };
}

/**
 * アップロードされたファイルの中身を保存する（owner と editor だけ）。
 * ブラウザが申告したハッシュは信用せず、ここで計算し直して一致したものだけ保存する。
 */
export async function storeBlob(userId: string, groupId: string, rawPath: string, claimedSha: string, data: Uint8Array) {
  await requireRole(db, userId, groupId, ["owner", "editor"]);
  const { mime } = checkFile(rawPath, data);
  const sha = sha256(data);
  if (sha !== claimedSha) throw new ValidationError("送信中にファイルが壊れました。もう一度試してください");
  await db
    .insert(blobs)
    .values({ sha256: sha, size: data.byteLength, mime, data: Buffer.from(data) })
    .onConflictDoNothing();
  return sha;
}

/**
 * まだ送る必要があるハッシュを返す。
 * よそのグループのファイルの有無が分からないよう、この勉強会のツリー（履歴を含む）にあるものだけを「ある」とみなす
 */
export async function missingBlobs(userId: string, groupId: string, shas: string[]) {
  await requireRole(db, userId, groupId, ["owner", "editor"]);
  const uniq = [...new Set(shas)].filter((s) => /^[0-9a-f]{64}$/.test(s));
  if (uniq.length === 0) return [];
  const have = await db
    .selectDistinct({ sha: groupFileHistory.sha256 })
    .from(groupFileHistory)
    .where(and(eq(groupFileHistory.groupId, groupId), inArray(groupFileHistory.sha256, uniq)));
  const set = new Set(have.map((h) => h.sha));
  return uniq.filter((s) => !set.has(s));
}

/**
 * ツリーのファイルを読む（表示・ダウンロード用）。勉強会のメンバーだけ。
 * sha を付けると、そのパスの過去の中身（履歴にあるもの）を返す
 */
export async function readTreeFile(userId: string, groupId: string, path: string, sha?: string | null) {
  await requireRole(db, userId, groupId);
  const row = sha
    ? (
        await db
          .select({ data: blobs.data, mime: blobs.mime, sha: blobs.sha256, size: blobs.size })
          .from(groupFileHistory)
          .innerJoin(blobs, eq(blobs.sha256, groupFileHistory.sha256))
          .where(and(eq(groupFileHistory.groupId, groupId), eq(groupFileHistory.path, path), eq(groupFileHistory.sha256, sha)))
          .limit(1)
      )[0]
    : (
        await db
          .select({ data: blobs.data, mime: blobs.mime, sha: blobs.sha256, size: blobs.size })
          .from(groupFiles)
          .innerJoin(blobs, eq(blobs.sha256, groupFiles.sha256))
          .where(and(eq(groupFiles.groupId, groupId), eq(groupFiles.path, path)))
      )[0];
  if (!row) throw new NotFoundError("ファイル");
  const kind: FileKind = ruleFor(path)?.kind ?? "download";
  return { ...row, kind };
}

/**
 * 本文の表示に使う情報（MarkdownView の assets）。md の中の相対パスを、勉強会のツリーから探す。
 * 権限の確認は呼ぶ側で済ませておく
 */
export async function documentAssets(groupId: string, docPath: string) {
  const rows = await db
    .select({ path: groupFiles.path, sha256: groupFiles.sha256 })
    .from(groupFiles)
    .where(eq(groupFiles.groupId, groupId));
  const mds = await db
    .select({ id: documents.id, path: documents.path })
    .from(documents)
    .where(and(eq(documents.groupId, groupId), isNull(documents.deletedAt)));
  return {
    base: `/api/groups/${groupId}/tree`,
    mainPath: docPath,
    files: Object.fromEntries(rows.map((r) => [r.path, r.sha256.slice(0, 16)])),
    docs: Object.fromEntries(mds.map((d) => [d.path, `/groups/${groupId}/docs/${d.id}`])),
  };
}
