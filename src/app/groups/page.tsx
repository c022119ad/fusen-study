import Link from "next/link";
import { joinGroupAction } from "@/app/actions";
import { Button, Page, PageTitle } from "@/components/ui";
import { requireUserOrRedirect } from "@/lib/authz";
import { listJoinableGroups, listMyGroups } from "@/lib/groups";
import { CreateGroupForm } from "./create-group-form";

const roleLabel = { owner: "owner", editor: "editor", member: "メンバー" } as const;

export default async function GroupsPage() {
  const user = await requireUserOrRedirect("/groups");
  const groups = await listMyGroups(user.id);
  const joinable = await listJoinableGroups(user.id);

  return (
    <Page>
      <PageTitle>勉強会</PageTitle>

      {groups.length === 0 ? (
        <p className="mb-10 text-muted">まだ勉強会に参加していません。下の一覧から参加するか、新しく作成してください。</p>
      ) : (
        <ul className="mb-10 divide-y divide-rule border-y border-rule">
          {groups.map((g) => (
            <li key={g.id}>
              <Link href={`/groups/${g.id}`} className="flex items-baseline justify-between gap-4 py-4 hover:bg-sheet">
                <span className="text-lg font-semibold">{g.name}</span>
                <span className="shrink-0 text-sm text-muted">
                  md {g.docCount}件、{g.memberCount}人、あなたは{roleLabel[g.role]}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {joinable.length > 0 && (
        <section className="mb-10">
          <h2 className="mb-2 font-semibold">ほかの勉強会</h2>
          <ul className="divide-y divide-rule border-y border-rule">
            {joinable.map((g) => (
              <li key={g.id} className="flex items-center justify-between gap-4 py-3">
                <span className="min-w-0">
                  <span className="block font-semibold">{g.name}</span>
                  <span className="block text-sm text-muted">
                    md {g.docCount}件、{g.memberCount}人
                  </span>
                </span>
                <form action={joinGroupAction.bind(null, g.id)}>
                  <Button variant="quiet">参加する</Button>
                </form>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="max-w-md">
        <CreateGroupForm />
      </div>
    </Page>
  );
}
