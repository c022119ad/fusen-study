import { notFound } from "next/navigation";
import { requireUserOrRedirect } from "@/lib/authz";
import { getDocument } from "@/lib/documents";
import { orNotFound } from "@/lib/errors";
import { documentAssets } from "@/lib/files";
import { listNotes } from "@/lib/notes";
import { Editor } from "./editor";

export default async function EditDocPage({ params }: { params: Promise<{ groupId: string; docId: string }> }) {
  const { groupId, docId } = await params;
  const user = await requireUserOrRedirect(`/groups/${groupId}/docs/${docId}/edit`);
  const { doc, role } = await orNotFound(getDocument(user.id, docId));
  if (doc.groupId !== groupId || (role !== "owner" && role !== "editor")) notFound();
  const assets = await documentAssets(doc.groupId, doc.path);
  const fixNotes = (await listNotes(user.id, docId, "all")).filter((n) => n.type === "fix" && n.status === "open");

  return (
    <Editor
      groupId={groupId}
      documentId={docId}
      initialTitle={doc.title}
      initialContent={doc.content}
      baseVersion={doc.latestVersion}
      assets={assets}
      fixNotes={fixNotes.map((n) => ({ id: n.id, body: n.body, exact: n.exact, authorName: n.authorName }))}
    />
  );
}
