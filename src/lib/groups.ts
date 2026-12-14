import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { documents, groupMembers, groups, user, type Role } from "@/db/schema";
import { requireRole } from "./authz";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";

/** 自分が所属する勉強会の一覧 */
export async function listMyGroups(userId: string) {
  return db
    .select({
      id: groups.id,
      name: groups.name,
      role: groupMembers.role,
      memberCount: sql<number>`(select count(*)::int from ${groupMembers} gm where gm.group_id = "groups"."id")`,
      docCount: sql<number>`(select count(*)::int from ${documents} d where d.group_id = "groups"."id" and d.deleted_at is null)`,
    })
    .from(groupMembers)
    .innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .where(eq(groupMembers.userId, userId))
    .orderBy(asc(groups.name));
}

export async function createGroup(userId: string, rawName: string) {
  const name = rawName.trim();
  if (!name) throw new ValidationError("勉強会の名前を入力してください");
  if (name.length > 100) throw new ValidationError("名前は100文字以内にしてください");

  return db.transaction(async (tx) => {
    const [g] = await tx
      .insert(groups)
      .values({ name, createdBy: userId })
      .returning({ id: groups.id });
    await tx.insert(groupMembers).values({ groupId: g.id, userId, role: "owner" });
    return g.id;
  });
}

/** メンバーとして勉強会を取得する。メンバーでなければ例外 */
export async function getGroupForMember(userId: string, groupId: string) {
  const role = await requireRole(db, userId, groupId);
  const [g] = await db.select().from(groups).where(eq(groups.id, groupId));
  if (!g) throw new NotFoundError("勉強会");
  return { group: g, role };
}

export async function listMembers(userId: string, groupId: string) {
  await requireRole(db, userId, groupId);
  return db
    .select({ userId: user.id, name: user.name, email: user.email, role: groupMembers.role })
    .from(groupMembers)
    .innerJoin(user, eq(user.id, groupMembers.userId))
    .where(eq(groupMembers.groupId, groupId))
    .orderBy(sql`case ${groupMembers.role} when 'owner' then 0 when 'editor' then 1 else 2 end`, asc(user.name));
}

/** まだ参加していない勉強会の一覧（自分で「参加する」ための一覧） */
export async function listJoinableGroups(userId: string) {
  return db
    .select({
      id: groups.id,
      name: groups.name,
      memberCount: sql<number>`(select count(*)::int from ${groupMembers} gm where gm.group_id = "groups"."id")`,
      docCount: sql<number>`(select count(*)::int from ${documents} d where d.group_id = "groups"."id" and d.deleted_at is null)`,
    })
    .from(groups)
    .where(
      sql`not exists (select 1 from ${groupMembers} gm where gm.group_id = "groups"."id" and gm.user_id = ${userId})`,
    )
    .orderBy(asc(groups.name));
}

/**
 * 勉強会に参加する（メンバーとして）。アプリに入れる人は Cloudflare の設定で絞られているので、誰でも参加できる。
 * editor などのロールは owner があとから変える
 */
export async function joinGroup(userId: string, groupId: string) {
  const [g] = await db.select({ id: groups.id }).from(groups).where(eq(groups.id, groupId));
  if (!g) throw new NotFoundError("勉強会");
  await db.insert(groupMembers).values({ groupId, userId, role: "member" }).onConflictDoNothing();
  return groupId;
}

/**
 * メンバーのロールを変える（owner だけが実行できる）。
 * owner の付与・取り消し、自分が owner を降りることもできるが、
 * 勉強会に owner が1人もいなくなる変更はできない。
 */
export async function setMemberRole(userId: string, groupId: string, targetUserId: string, role: Role) {
  const r = z.enum(["owner", "editor", "member"]).safeParse(role);
  if (!r.success) throw new ValidationError("ロールが正しくありません");

  return db.transaction(async (tx) => {
    // 同じ勉強会の行をロックして、2人の owner が同時にお互いを外すような競合を防ぐ
    const rows = await tx
      .select({ userId: groupMembers.userId, role: groupMembers.role })
      .from(groupMembers)
      .where(eq(groupMembers.groupId, groupId))
      .for("update");

    const me = rows.find((m) => m.userId === userId);
    if (!me || me.role !== "owner") throw new ForbiddenError();
    const target = rows.find((m) => m.userId === targetUserId);
    if (!target) throw new NotFoundError("メンバー");
    if (target.role === r.data) return { selfDemoted: false };

    const owners = rows.filter((m) => m.role === "owner").length;
    if (target.role === "owner" && owners <= 1) {
      throw new ValidationError("owner が1人だけなので外せません。先にほかのメンバーを owner にしてください");
    }

    await tx
      .update(groupMembers)
      .set({ role: r.data })
      .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, targetUserId)));
    return { selfDemoted: targetUserId === userId };
  });
}

