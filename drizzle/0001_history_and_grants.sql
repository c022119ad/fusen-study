-- 付箋・返信の変更履歴（作成・更新・削除のたびに記録）
CREATE FUNCTION log_history() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO note_history (table_name, record_id, op, old_row, new_row)
  VALUES (TG_TABLE_NAME, COALESCE(NEW.id, OLD.id), TG_OP,
          CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END,
          CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END);
  RETURN COALESCE(NEW, OLD);
END $$;
--> statement-breakpoint
CREATE TRIGGER notes_history AFTER INSERT OR UPDATE OR DELETE ON notes
  FOR EACH ROW EXECUTE FUNCTION log_history();
--> statement-breakpoint
CREATE TRIGGER replies_history AFTER INSERT OR UPDATE OR DELETE ON replies
  FOR EACH ROW EXECUTE FUNCTION log_history();
--> statement-breakpoint
-- アプリ用DBユーザ（studyapp_app）の権限。必要な操作だけを許可する
GRANT SELECT, INSERT, UPDATE ON "user", account, groups, documents, notes, replies TO studyapp_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON session, verification, group_members TO studyapp_app;
--> statement-breakpoint
-- 版は追記のみ、履歴は読むだけ
GRANT SELECT, INSERT ON document_versions TO studyapp_app;
--> statement-breakpoint
GRANT SELECT ON note_history TO studyapp_app;
--> statement-breakpoint
REVOKE ALL ON FUNCTION log_history() FROM PUBLIC;
