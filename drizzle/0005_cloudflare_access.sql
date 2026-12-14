-- ログインを Cloudflare Access に切り替える。パスワード・セッション（Better Auth）と招待リンクをなくす
DROP TABLE IF EXISTS "account" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "session" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "verification" CASCADE;--> statement-breakpoint
ALTER TABLE "groups" DROP CONSTRAINT IF EXISTS "groups_invite_token_unique";--> statement-breakpoint
ALTER TABLE "groups" DROP COLUMN IF EXISTS "invite_token";
