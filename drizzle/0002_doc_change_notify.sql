-- 付箋・返信・本文が変わったら、そのドキュメントのIDを通知する（リアルタイム反映用）
-- アプリは LISTEN doc_changes で受け取り、開いている画面へ SSE で知らせる
CREATE FUNCTION notify_doc_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  doc uuid;
BEGIN
  IF TG_TABLE_NAME = 'notes' THEN
    doc := COALESCE(NEW.document_id, OLD.document_id);
  ELSIF TG_TABLE_NAME = 'replies' THEN
    SELECT document_id INTO doc FROM notes WHERE id = COALESCE(NEW.note_id, OLD.note_id);
  ELSIF TG_TABLE_NAME = 'documents' THEN
    doc := COALESCE(NEW.id, OLD.id);
  END IF;
  IF doc IS NOT NULL THEN
    PERFORM pg_notify('doc_changes', doc::text);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER notes_notify AFTER INSERT OR UPDATE OR DELETE ON notes
  FOR EACH ROW EXECUTE FUNCTION notify_doc_change();
--> statement-breakpoint
CREATE TRIGGER replies_notify AFTER INSERT OR UPDATE OR DELETE ON replies
  FOR EACH ROW EXECUTE FUNCTION notify_doc_change();
--> statement-breakpoint
CREATE TRIGGER documents_notify AFTER UPDATE ON documents
  FOR EACH ROW EXECUTE FUNCTION notify_doc_change();
--> statement-breakpoint
REVOKE ALL ON FUNCTION notify_doc_change() FROM PUBLIC;
