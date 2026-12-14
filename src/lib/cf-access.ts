import "server-only";
import { createRemoteJWKSet, jwtVerify } from "jose";

/*
  Cloudflare Access（Zero Trust）の認証を確かめる。

  Cloudflare Access を通ったリクエストには、Cloudflare が署名した JWT が付いてくる
  （ヘッダ Cf-Access-Jwt-Assertion、Cookie CF_Authorization）。
  その署名を Cloudflare の公開鍵で検証し、宛先（AUD）と発行元（チーム）が正しいものだけを信用する。

  ヘッダのメールアドレス（Cf-Access-Authenticated-User-Email）だけを信じてはいけない。
  Cloudflare を通らずにアプリへ直接届く経路（研究室内からの http://<IP>:<ポート>）があると、
  ヘッダを書き換えるだけでなりすませてしまうため。
*/

export type AccessIdentity = { email: string };

/**
 * .env の設定。チームが無ければ null（そのときは全員を拒否する）。
 * - CF_ACCESS_TEAM_DOMAIN: チーム名（〇〇）か「〇〇.cloudflareaccess.com」。テストのときだけ http://... も受け付ける
 * - CF_ACCESS_AUD: このアプリの AUD タグ。書けば「このアプリ宛ての証明か」も確かめる。
 *   空なら照合を省く（署名と発行元のチームは確かめるので、偽造やなりすましは防げる。
 *   ただし同じチームのほかの Access アプリ宛ての証明でも入れる）
 */
export function accessConfig() {
  const team = (process.env.CF_ACCESS_TEAM_DOMAIN ?? "").trim().replace(/\/+$/, "").replace(/^https:\/\//, "");
  const aud = (process.env.CF_ACCESS_AUD ?? "").trim() || null;
  if (!team) return null;
  if (!/^https?:\/\//.test(team) && !/^[a-z0-9-]+(\.[a-z0-9-]+)*$/i.test(team)) return null;
  const host = team.includes(".") ? team : `${team}.cloudflareaccess.com`;
  const issuer = /^http:\/\//.test(team) ? team : `https://${host}`;
  return { issuer, aud };
}

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
function jwks(issuer: string) {
  let set = jwksCache.get(issuer);
  if (!set) {
    // 公開鍵は Cloudflare が定期的に入れ替えるので、URL から取得してキャッシュする（jose が自動で更新する）
    set = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`), { cooldownDuration: 30_000, cacheMaxAge: 10 * 60_000 });
    jwksCache.set(issuer, set);
  }
  return set;
}

/** 署名つきトークンを取り出す（ヘッダを優先し、なければ Cookie） */
export function readAccessToken(headers: Headers): string | null {
  const h = headers.get("cf-access-jwt-assertion");
  if (h) return h;
  const cookie = headers.get("cookie") ?? "";
  const m = /(?:^|;\s*)CF_Authorization=([^;]+)/.exec(cookie);
  return m ? decodeURIComponent(m[1]) : null;
}

/** トークンを検証し、ログインした人のメールアドレスを返す。正しくなければ null */
export async function verifyAccessToken(token: string | null): Promise<AccessIdentity | null> {
  const cfg = accessConfig();
  if (!cfg || !token) return null;
  try {
    const { payload } = await jwtVerify(token, jwks(cfg.issuer), {
      issuer: cfg.issuer,
      ...(cfg.aud ? { audience: cfg.aud } : {}),
      algorithms: ["RS256"],
      clockTolerance: 30,
    });
    // サービストークン（機械用）にはメールアドレスが無いので、人のログインとして扱わない
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) return null;
    return { email };
  } catch (e) {
    // 期限切れ・署名違いは「ログインしていない」として扱う。公開鍵が取れないなど想定外のものはログに残す
    const code = (e as { code?: string }).code ?? "";
    if (!/^ERR_JW[TS]_/.test(code) && code !== "ERR_JOSE_NOT_SUPPORTED") console.error("Cloudflare Access の検証に失敗しました", e);
    return null;
  }
}

/** Cloudflare Access のログアウト（Cloudflare 側のセッションを消す） */
export const ACCESS_LOGOUT_URL = "/cdn-cgi/access/logout";
