import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { db, type Db, type Tx } from "@/db";
import { groupMembers, type Role } from "@/db/schema";
import { readAccessToken, verifyAccessToken } from "./cf-access";
import { ForbiddenError, UnauthorizedError } from "./errors";
import { findOrCreateUser } from "./users";

/**
 * ログイン中のユーザを返す。ユーザの特定はこの関数だけで行う。
 * ログインは Cloudflare Access に任せ、Cloudflare が署名した証明（JWT）を検証して、
 * そのメールアドレスのユーザを返す（初めての人なら作る）。証明が無い・正しくなければ null。
 */
export const getCurrentUser = cache(async () => {
  const identity = await verifyAccessToken(readAccessToken(await headers()));
  return identity ? findOrCreateUser(identity.email) : null;
});

/** ログイン必須の処理で使う。未ログインなら例外 */
export async function requireUser() {
  const user = await getCurrentUser();
  if (!user) throw new UnauthorizedError();
  return user;
}

/** ログイン必須の画面で使う。Cloudflare の認証を通っていなければ案内の画面へ */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export async function requireUserOrRedirect(_next?: string) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}

/** 勉強会での役割を確認する。メンバーでない、または役割が足りなければ例外 */
export async function requireRole(
  conn: Db | Tx,
  userId: string,
  groupId: string,
  roles: Role[] = ["owner", "editor", "member"],
): Promise<Role> {
  const [m] = await conn
    .select({ role: groupMembers.role })
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)));
  if (!m || !roles.includes(m.role)) throw new ForbiddenError();
  return m.role;
}

/** 変更履歴に「誰が変更したか」を残すため、書き込みトランザクションの最初に呼ぶ */
export async function setActor(tx: Tx, userId: string) {
  await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
}

export function canEdit(role: Role) {
  return role === "owner" || role === "editor";
}

export { db };
