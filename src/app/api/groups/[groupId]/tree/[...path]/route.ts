import { getCurrentUser } from "@/lib/authz";
import { AppError } from "@/lib/errors";
import { normalizePath } from "@/lib/file-rules";
import { readTreeFile } from "@/lib/files";

export const dynamic = "force-dynamic";

/** 直接開かれても中のスクリプトやフォームが動かないようにする（SVG・PDF） */
const SANDBOX = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox";

/**
 * 勉強会のツリーのファイル（図・実験結果など）を返す。
 * GET /api/groups/<勉強会ID>/tree/<パス>?h=<中身のハッシュの先頭>
 *   h はキャッシュの目印。?sha=<ハッシュ全体> を付けると履歴にある過去の中身を返す
 * ログインしていて、その勉強会のメンバーである人にだけ返す。
 */
export async function GET(request: Request, { params }: { params: Promise<{ groupId: string; path: string[] }> }) {
  const { groupId, path: segs } = await params;
  const user = await getCurrentUser();
  if (!user) return new Response("Unauthorized", { status: 401 });

  const path = normalizePath(segs.map((s) => decodeURIComponent(s)).join("/"));
  const q = new URL(request.url).searchParams;
  const sha = q.get("sha");
  if (!path || !/^[0-9a-f-]{36}$/.test(groupId) || (sha !== null && !/^[0-9a-f]{64}$/.test(sha)))
    return new Response("Not Found", { status: 404 });

  let f;
  try {
    f = await readTreeFile(user.id, groupId, path, sha);
  } catch (e) {
    if (e instanceof AppError) return new Response("Not Found", { status: 404 });
    throw e;
  }

  // 目印のハッシュが今の中身と合うときだけ、長く覚えさせる
  const h = q.get("h");
  const pinned = Boolean(sha) || (h !== null && h.length >= 8 && f.sha.startsWith(h));
  const etag = `"${f.sha}"`;
  const headers = new Headers({
    "Content-Type": f.mime,
    "Content-Length": String(f.size),
    "X-Content-Type-Options": "nosniff",
    // ハッシュ付きの URL は中身が変わらない（変われば URL が変わる）。ログインした本人のブラウザにだけ残す
    "Cache-Control": pinned ? "private, max-age=31536000, immutable" : "private, no-cache",
    ETag: etag,
    "Cross-Origin-Resource-Policy": "same-origin",
  });
  const name = encodeURIComponent(path.slice(path.lastIndexOf("/") + 1));
  if (f.kind === "download") {
    headers.set("Content-Disposition", `attachment; filename*=UTF-8''${name}`);
  } else {
    headers.set("Content-Disposition", `inline; filename*=UTF-8''${name}`);
    headers.set("Content-Security-Policy", SANDBOX);
  }
  if (request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });
  return new Response(new Uint8Array(f.data), { headers });
}
