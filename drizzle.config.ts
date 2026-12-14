import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dbCredentials: {
    // マイグレーションはテーブル所有者のユーザで実行する
    url: process.env.MIGRATE_DATABASE_URL ?? "",
  },
});
