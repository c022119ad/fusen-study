import { Page, PageTitle } from "@/components/ui";
import { requireRole, requireUserOrRedirect, db } from "@/lib/authz";
import { orNotFound } from "@/lib/errors";
import { getGroupForMember, listMembers } from "@/lib/groups";
import { MemberRole } from "./member-role";

export default async function SettingsPage({ params }: { params: Promise<{ groupId: string }> }) {
  const { groupId } = await params;
  const user = await requireUserOrRedirect(`/groups/${groupId}/settings`);
  await orNotFound(requireRole(db, user.id, groupId, ["owner"]));
  const { group } = await getGroupForMember(user.id, groupId);
  const members = await listMembers(user.id, groupId);
  const ownerCount = members.filter((m) => m.role === "owner").length;

  return (
    <Page>
      <PageTitle back={{ href: `/groups/${groupId}`, label: group.name }}>メンバー</PageTitle>

      <section>
        <h2 className="mb-1 font-semibold">メンバー {members.length}人</h2>
        <p className="mb-3 text-sm text-muted">
          メンバーは、勉強会の一覧の「参加する」から自分で参加します。参加した人は最初は「メンバー」なので、md
          を直してもらう人は editor にしてください。owner は複数人にできます。owner が1人だけのときは、その人のロールは変えられません。
        </p>
        <ul className="divide-y divide-rule border-y border-rule">
          {members.map((m) => (
            <li key={m.userId} className="flex items-center justify-between gap-4 py-3">
              <span className="min-w-0">
                <span className="block font-semibold">
                  {m.name}
                  {m.userId === user.id && <span className="ml-1 text-xs font-normal text-muted">（自分）</span>}
                </span>
                <span className="block truncate text-xs text-muted">{m.email}</span>
              </span>
              <MemberRole
                groupId={groupId}
                userId={m.userId}
                role={m.role}
                isSelf={m.userId === user.id}
                lastOwner={m.role === "owner" && ownerCount <= 1}
              />
            </li>
          ))}
        </ul>
      </section>
    </Page>
  );
}
