-- 勉強会ごとに1つのフォルダツリーを持つ形に変える。
--   ・フォルダ（group_folders）と md 以外のファイル（group_files）は勉強会ごとに1つ。ファイルの履歴は group_file_history
--   ・md は今まで通り documents（版つき）で、ツリーの中のパスを documents.path に持つ
-- 既存の資料と図は、ツリーの一番上に並べ直す（lec01.md、assets01/…）。
-- ほかの資料と同じパスで中身の違うファイルがある資料だけ、その資料の名前のフォルダの下に入れる。

CREATE TABLE "group_file_history" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "group_file_history_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"group_id" uuid NOT NULL,
	"path" text NOT NULL,
	"sha256" text,
	"action" text NOT NULL,
	"from_path" text,
	"user_id" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "group_files" (
	"group_id" uuid NOT NULL,
	"path" text NOT NULL,
	"sha256" text NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_files_group_id_path_pk" PRIMARY KEY("group_id","path")
);
--> statement-breakpoint
CREATE TABLE "group_folders" (
	"group_id" uuid NOT NULL,
	"path" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_folders_group_id_path_pk" PRIMARY KEY("group_id","path")
);
--> statement-breakpoint
ALTER TABLE "group_file_history" ADD CONSTRAINT "group_file_history_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_file_history" ADD CONSTRAINT "group_file_history_sha256_blobs_sha256_fk" FOREIGN KEY ("sha256") REFERENCES "public"."blobs"("sha256") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_file_history" ADD CONSTRAINT "group_file_history_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_files" ADD CONSTRAINT "group_files_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_files" ADD CONSTRAINT "group_files_sha256_blobs_sha256_fk" FOREIGN KEY ("sha256") REFERENCES "public"."blobs"("sha256") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_files" ADD CONSTRAINT "group_files_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_folders" ADD CONSTRAINT "group_folders_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_folders" ADD CONSTRAINT "group_folders_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "group_file_history_path_idx" ON "group_file_history" USING btree ("group_id","path");--> statement-breakpoint
CREATE INDEX "group_files_sha_idx" ON "group_files" USING btree ("sha256");--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "path" text;--> statement-breakpoint
DO $$
DECLARE
  d record;
  name text;
  base text;
  prefix text;
  final text;
BEGIN
  FOR d IN
    SELECT doc.id, doc.group_id, doc.folder_name, doc.title, doc.created_by, v.main_path, doc.latest_version
    FROM documents doc
    JOIN document_versions v ON v.document_id = doc.id AND v.version_no = doc.latest_version
    ORDER BY doc.group_id, doc.sort_order, doc.created_at
  LOOP
    -- 資料の名前: フォルダ名（lec01）。無ければタイトル（/ や制御文字は _ に）
    name := coalesce(d.folder_name, left(regexp_replace(regexp_replace(d.title, '[/\\[:cntrl:]]', '_', 'g'), '^\.+', ''), 100));
    IF name IS NULL OR name = '' THEN name := 'doc-' || left(d.id::text, 8); END IF;
    base := coalesce(d.main_path, name || '.md');
    prefix := '';
    IF EXISTS (SELECT 1 FROM documents o WHERE o.group_id = d.group_id AND o.path = base)
       OR EXISTS (
         SELECT 1 FROM document_files f
         JOIN group_files g ON g.group_id = d.group_id AND g.path = f.path
         WHERE f.document_id = d.id AND f.version_no = d.latest_version AND g.sha256 <> f.sha256)
    THEN
      prefix := name || '/';
    END IF;
    final := prefix || base;
    IF EXISTS (SELECT 1 FROM documents o WHERE o.group_id = d.group_id AND o.path = final) THEN
      final := prefix || regexp_replace(base, '\.(md|markdown)$', '') || '-' || left(d.id::text, 8) || '.md';
    END IF;
    UPDATE documents SET path = final WHERE id = d.id;
    INSERT INTO group_files (group_id, path, sha256, updated_by, updated_at)
      SELECT d.group_id, prefix || f.path, f.sha256, d.created_by, now()
      FROM document_files f WHERE f.document_id = d.id AND f.version_no = d.latest_version
      ON CONFLICT (group_id, path) DO NOTHING;
  END LOOP;
END $$;--> statement-breakpoint
INSERT INTO group_file_history (group_id, path, sha256, action, user_id, at)
  SELECT group_id, path, sha256, 'put', updated_by, updated_at FROM group_files;--> statement-breakpoint
-- ファイルと md の置き場所の親フォルダを、すべてフォルダとして登録する
INSERT INTO group_folders (group_id, path)
  SELECT DISTINCT x.group_id, array_to_string((string_to_array(x.path, '/'))[1:n], '/')
  FROM (SELECT group_id, path FROM group_files UNION ALL SELECT group_id, path FROM documents) x
  CROSS JOIN LATERAL generate_series(1, array_length(string_to_array(x.path, '/'), 1) - 1) AS n
ON CONFLICT DO NOTHING;--> statement-breakpoint
ALTER TABLE "documents" ALTER COLUMN "path" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "documents_group_path_uq" ON "documents" USING btree ("group_id","path") WHERE "documents"."deleted_at" is null;--> statement-breakpoint
DROP TABLE "document_files" CASCADE;--> statement-breakpoint
DROP INDEX IF EXISTS "documents_group_folder_uq";--> statement-breakpoint
ALTER TABLE "document_versions" DROP COLUMN "main_path";--> statement-breakpoint
ALTER TABLE "documents" DROP COLUMN "folder_name";--> statement-breakpoint
-- アプリはツリーの今の状態を書き換えられる（置く・移す・消す）。履歴は読み取りと追加だけ
GRANT SELECT, INSERT, UPDATE, DELETE ON group_files, group_folders TO studyapp_app;--> statement-breakpoint
GRANT SELECT, INSERT ON group_file_history TO studyapp_app;
