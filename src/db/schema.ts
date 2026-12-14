import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/* ------------------------------------------------------------------ */
/* ユーザ（ログインは Cloudflare Access。メールアドレスで本人を見分ける）     */
/* ------------------------------------------------------------------ */

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/* ------------------------------------------------------------------ */
/* アプリ                                                               */
/* ------------------------------------------------------------------ */

export const memberRole = pgEnum("member_role", ["owner", "editor", "member"]);
export const noteType = pgEnum("note_type", ["question", "fix", "note", "homework"]);
export const noteStatus = pgEnum("note_status", ["open", "done"]);

export type Role = (typeof memberRole.enumValues)[number];
export type NoteType = (typeof noteType.enumValues)[number];

export const groups = pgTable("groups", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  createdBy: text("created_by")
    .notNull()
    .references(() => user.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const groupMembers = pgTable(
  "group_members",
  {
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: memberRole("role").notNull().default("member"),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.userId] }), index("group_members_user_idx").on(t.userId)],
);

export const documents = pgTable(
  "documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    latestVersion: integer("latest_version").notNull().default(1),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /** 勉強会のツリーの中での md のパス（lec01.md、contents/lec02.md など）。図の相対パスの起点 */
    path: text("path").notNull(),
  },
  (t) => [
    index("documents_group_idx").on(t.groupId),
    // ごみ箱の資料は同じパスを空ける（戻すときに空いているか確かめる）
    uniqueIndex("documents_group_path_uq").on(t.groupId, t.path).where(sql`${t.deletedAt} is null`),
  ],
);

export const documentVersions = pgTable(
  "document_versions",
  {
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    versionNo: integer("version_no").notNull(),
    content: text("content").notNull(),
    message: text("message").notNull().default(""),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.documentId, t.versionNo] })],
);

export const notes = pgTable(
  "notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
    type: noteType("type").notNull(),
    status: noteStatus("status").notNull().default("open"),
    body: text("body").notNull(),
    exact: text("exact").notNull(),
    prefix: text("prefix").notNull(),
    suffix: text("suffix").notNull(),
    headingPath: text("heading_path").array().notNull(),
    versionNo: integer("version_no").notNull(),
    resolvedVersion: integer("resolved_version"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [index("notes_document_idx").on(t.documentId).where(sql`${t.deletedAt} is null`)],
);

export const replies = pgTable(
  "replies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    noteId: uuid("note_id")
      .notNull()
      .references(() => notes.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [index("replies_note_idx").on(t.noteId)],
);

/** 付箋・返信の変更履歴。書き込みはトリガーだけが行う（drizzle/ のカスタムマイグレーション参照） */
export const noteHistory = pgTable(
  "note_history",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    tableName: text("table_name").notNull(),
    recordId: uuid("record_id").notNull(),
    op: text("op").notNull(),
    oldRow: jsonb("old_row"),
    newRow: jsonb("new_row"),
    changedBy: text("changed_by").default(sql`current_setting('app.user_id', true)`),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("note_history_record_idx").on(t.recordId, t.changedAt.desc())],
);

/* ------------------------------------------------------------------ */
/* 図や実験結果のファイル                                                */
/* ------------------------------------------------------------------ */

/** ファイルの中身。中身の SHA-256 で見分けるので、同じファイルは1回だけ保存する。一度入れたら書き換えない */
export const blobs = pgTable("blobs", {
  sha256: text("sha256").primaryKey(),
  size: integer("size").notNull(),
  mime: text("mime").notNull(),
  data: bytea("data").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** 勉強会のツリーのフォルダ（空のフォルダも残すため、明示的に持つ） */
export const groupFolders = pgTable(
  "group_folders",
  {
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    createdBy: text("created_by").references(() => user.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.path] })],
);

/** 勉強会のツリーの、md 以外のファイル（今の状態）。md は documents が持つ */
export const groupFiles = pgTable(
  "group_files",
  {
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    sha256: text("sha256")
      .notNull()
      .references(() => blobs.sha256),
    updatedBy: text("updated_by").references(() => user.id),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.path] }), index("group_files_sha_idx").on(t.sha256)],
);

/** ファイルの履歴（置いた・消した・移した）。前の中身に戻すのに使う。書き換えも削除もしない */
export const groupFileHistory = pgTable(
  "group_file_history",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    /** 置いたときの中身。消したときは null */
    sha256: text("sha256").references(() => blobs.sha256),
    action: text("action", { enum: ["put", "delete", "move"] }).notNull(),
    /** 移したときの元のパス */
    fromPath: text("from_path"),
    userId: text("user_id").references(() => user.id),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("group_file_history_path_idx").on(t.groupId, t.path)],
);
