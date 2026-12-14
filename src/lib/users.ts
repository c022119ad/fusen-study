import "server-only";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { user } from "@/db/schema";
import { ValidationError } from "./errors";

export type CurrentUser = { id: string; name: string; email: string };

/**
 * Cloudflare の認証を通ったメールアドレスのユーザを返す。初めての人なら作る。
 * 表示名は最初はメールアドレスの @ の前にし、本人があとで変えられる（/profile）
 */
export async function findOrCreateUser(email: string): Promise<CurrentUser> {
  const pick = { id: user.id, name: user.name, email: user.email };
  const [found] = await db.select(pick).from(user).where(eq(user.email, email));
  if (found) return found;
  const name = email.slice(0, email.indexOf("@")).slice(0, 40) || email;
  // 同じ人の最初のリクエストが同時に来ても1人分だけ作る（email は一意）
  await db
    .insert(user)
    .values({ id: randomUUID(), name, email, emailVerified: true })
    .onConflictDoNothing({ target: user.email });
  const [created] = await db.select(pick).from(user).where(eq(user.email, email));
  return created;
}

/** 表示名を変える（本人だけ） */
export async function updateDisplayName(userId: string, raw: string) {
  const name = raw.trim();
  if (!name) throw new ValidationError("表示名を入力してください");
  if (name.length > 40) throw new ValidationError("表示名は40文字以内にしてください");
  await db.update(user).set({ name, updatedAt: new Date() }).where(eq(user.id, userId));
}
