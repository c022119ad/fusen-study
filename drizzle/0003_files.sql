-- 図や実験結果のファイル（中身は blobs、版ごとの一覧は document_files）
-- 資料にフォルダ名、版に本文 md のパスを追加する
CREATE TABLE "blobs" (
	"sha256" text PRIMARY KEY NOT NULL,
	"size" integer NOT NULL,
	"mime" text NOT NULL,
	"data" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_files" (
	"document_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"path" text NOT NULL,
	"sha256" text NOT NULL,
	CONSTRAINT "document_files_document_id_version_no_path_pk" PRIMARY KEY("document_id","version_no","path")
);
--> statement-breakpoint
ALTER TABLE "document_versions" ADD COLUMN "main_path" text;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "folder_name" text;--> statement-breakpoint
ALTER TABLE "document_files" ADD CONSTRAINT "document_files_sha256_blobs_sha256_fk" FOREIGN KEY ("sha256") REFERENCES "public"."blobs"("sha256") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_files" ADD CONSTRAINT "document_files_document_id_version_no_document_versions_document_id_version_no_fk" FOREIGN KEY ("document_id","version_no") REFERENCES "public"."document_versions"("document_id","version_no") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_files_sha_idx" ON "document_files" USING btree ("sha256");--> statement-breakpoint
CREATE UNIQUE INDEX "documents_group_folder_uq" ON "documents" USING btree ("group_id","folder_name") WHERE "documents"."folder_name" is not null;--> statement-breakpoint
-- 画像や PDF はすでに圧縮されているので、PostgreSQL での圧縮を省く
ALTER TABLE "blobs" ALTER COLUMN "data" SET STORAGE EXTERNAL;
--> statement-breakpoint
-- アプリは読み取りと追加だけ。書き換えと削除はできない（過去の版の図を消されないように）
GRANT SELECT, INSERT ON blobs, document_files TO studyapp_app;
