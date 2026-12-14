import { getCurrentUser } from "@/lib/authz";
import { AppError, ForbiddenError, ValidationError } from "@/lib/errors";
import { fileLimits, storeBlob } from "@/lib/files";

export const dynamic = "force-dynamic";

/** よそのサイトから送らせないよう、Origin がこのアプリ自身であることを確かめる */
function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    return false;
  }
  const own = [request.headers.get("x-forwarded-host"), request.headers.get("host")].filter(Boolean);
  return own.includes(host);
}

/** 本文を読みながら大きさを数え、上限を超えたらその場で打ち切る */
async function readLimited(request: Request, limit: number) {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > limit) throw new ValidationError("ファイルが大きすぎます");
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new ValidationError("ファイルが大きすぎます");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/**
 * 図や実験結果のファイルを1つ受け取って保存する（owner と editor だけ）。
 * POST /api/groups/<勉強会ID>/files
 *   X-File-Path:   フォルダ内のパス（encodeURIComponent したもの）
 *   X-File-Sha256: 中身の SHA-256（サーバで計算し直して照合する）
 *   本文:          ファイルの中身そのもの
 */
export async function POST(request: Request, { params }: { params: Promise<{ groupId: string }> }) {
  const { groupId } = await params;
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "ログインしてください" }, { status: 401 });
  if (!sameOrigin(request)) return Response.json({ error: "このページからは送れません" }, { status: 403 });
  if (!/^[0-9a-f-]{36}$/.test(groupId)) return Response.json({ error: "見つかりません" }, { status: 404 });

  try {
    let path: string;
    try {
      path = decodeURIComponent(request.headers.get("x-file-path") ?? "");
    } catch {
      throw new ValidationError("ファイル名が正しくありません");
    }
    const claimed = (request.headers.get("x-file-sha256") ?? "").toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(claimed)) throw new ValidationError("ハッシュが正しくありません");
    const data = await readLimited(request, fileLimits().fileBytes);
    const sha = await storeBlob(user.id, groupId, path, claimed, data);
    return Response.json({ sha256: sha });
  } catch (e) {
    if (e instanceof ForbiddenError) return Response.json({ error: "この勉強会に資料を追加する権限がありません" }, { status: 403 });
    if (e instanceof AppError) return Response.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
