import { restoreDocumentAction } from "@/app/actions";
import { Button, Page, PageTitle } from "@/components/ui";
import { db, requireRole, requireUserOrRedirect } from "@/lib/authz";
import { listTrashedDocuments } from "@/lib/documents";
import { orNotFound } from "@/lib/errors";
import { getGroupForMember } from "@/lib/groups";

export default async function TrashPage({ params }: { params: Promise<{ groupId: string }> }) {
  const { groupId } = await params;
  const user = await requireUserOrRedirect(`/groups/${groupId}/trash`);
  await orNotFound(requireRole(db, user.id, groupId, ["owner"]));
  const { group } = await getGroupForMember(user.id, groupId);
  const items = await listTrashedDocuments(user.id, groupId);

  return (
    <Page>
      <PageTitle back={{ href: `/groups/${groupId}`, label: group.name }}>ゴミ箱</PageTitle>
      <p className="mb-6 text-sm text-muted">
        削除したmdです。元に戻すと、付箋や版の履歴も含めてmd一覧の最後に戻ります。
      </p>

      {items.length === 0 ? (
        <p className="border-y border-rule py-10 text-center text-muted">ゴミ箱は空です</p>
      ) : (
        <ul className="divide-y divide-rule border-y border-rule">
          {items.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-4 py-3">
              <span className="min-w-0">
                <span className="block truncate font-semibold">{d.title}</span>
                <span className="text-xs text-muted">
                  {d.deletedAt?.toLocaleDateString("ja-JP")} に削除、付箋{d.noteCount}件、版{d.latestVersion}
                </span>
              </span>
              <form action={restoreDocumentAction.bind(null, groupId, d.id)}>
                <Button variant="quiet">元に戻す</Button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}
