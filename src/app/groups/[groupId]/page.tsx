import Link from "next/link";
import { Page, PageTitle } from "@/components/ui";
import { canEdit, requireUserOrRedirect } from "@/lib/authz";
import { countTrashedDocuments } from "@/lib/documents";
import { orNotFound } from "@/lib/errors";
import { getGroupForMember } from "@/lib/groups";
import { allFolders, listDir } from "@/lib/tree";
import { Explorer } from "./explorer";

export default async function GroupPage({
  params,
  searchParams,
}: {
  params: Promise<{ groupId: string }>;
  searchParams: Promise<{ trashed?: string; dir?: string }>;
}) {
  const { groupId } = await params;
  const { trashed, dir } = await searchParams;
  const user = await requireUserOrRedirect(`/groups/${groupId}`);
  const { group, role } = await orNotFound(getGroupForMember(user.id, groupId));
  const tree = await orNotFound(listDir(user.id, groupId, typeof dir === "string" ? dir : ""));
  const folders = canEdit(role) ? await allFolders(user.id, groupId) : [];
  const trashCount = role === "owner" ? await countTrashedDocuments(groupId) : 0;

  return (
    <Page wide>
      <PageTitle back={{ href: "/groups", label: "勉強会一覧" }}>{group.name}</PageTitle>

      {trashed && role === "owner" && (
        <p role="status" className="mb-6 rounded-md bg-accent-soft px-4 py-3 text-sm">
          mdをゴミ箱に移しました。間違えた場合は{" "}
          <Link href={`/groups/${groupId}/trash`} className="font-semibold text-accent underline">
            ゴミ箱
          </Link>{" "}
          から元に戻せます。
        </p>
      )}

      <div className="mb-4 flex flex-wrap items-center justify-end gap-3 text-sm">
        {role === "owner" && trashCount > 0 && (
          <Link href={`/groups/${groupId}/trash`} className="rounded-md px-3 py-1.5 text-muted hover:text-ink">
            ゴミ箱 {trashCount}
          </Link>
        )}
        {role === "owner" && (
          <Link href={`/groups/${groupId}/settings`} className="rounded-md border border-rule bg-sheet px-3 py-1.5 hover:border-muted">
            メンバー
          </Link>
        )}
      </div>

      <Explorer groupId={groupId} dir={tree.dir} entries={tree.entries} canEdit={canEdit(role)} folders={folders} />
    </Page>
  );
}
