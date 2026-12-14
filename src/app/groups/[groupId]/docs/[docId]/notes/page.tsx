import { notFound } from "next/navigation";
import { requireUserOrRedirect } from "@/lib/authz";
import { getDocument } from "@/lib/documents";
import { orNotFound } from "@/lib/errors";
import { getGroupForMember } from "@/lib/groups";
import { listNotes } from "@/lib/notes";
import { NotesBoard } from "./notes-board";

export default async function NotesPage({ params }: { params: Promise<{ groupId: string; docId: string }> }) {
  const { groupId, docId } = await params;
  const base = `/groups/${groupId}/docs/${docId}`;
  const user = await requireUserOrRedirect(`${base}/notes`);
  const { doc, role } = await orNotFound(getDocument(user.id, docId));
  if (doc.groupId !== groupId) notFound();
  const { group } = await getGroupForMember(user.id, groupId);
  const notes = await listNotes(user.id, docId, "all");

  return (
    <NotesBoard
      documentId={docId}
      groupName={group.name}
      groupHref={`/groups/${groupId}`}
      docHref={base}
      title={doc.title}
      content={doc.content}
      notes={notes}
      role={role}
    />
  );
}
