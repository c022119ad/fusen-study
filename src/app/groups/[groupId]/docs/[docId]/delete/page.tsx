import { notFound } from "next/navigation";
import { Page, PageTitle } from "@/components/ui";
import { requireUserOrRedirect } from "@/lib/authz";
import { getDeleteSummary } from "@/lib/documents";
import { orNotFound } from "@/lib/errors";
import { DeleteForm } from "./delete-form";

export default async function DeleteDocPage({ params }: { params: Promise<{ groupId: string; docId: string }> }) {
  const { groupId, docId } = await params;
  const user = await requireUserOrRedirect(`/groups/${groupId}/docs/${docId}/delete`);
  // owner 以外は 404
  const d = await orNotFound(getDeleteSummary(user.id, docId));
  if (d.groupId !== groupId) notFound();

  return (
    <Page>
      <PageTitle back={{ href: `/groups/${groupId}/docs/${docId}`, label: d.title }}>mdをゴミ箱に移す</PageTitle>

      <div className="mb-8 max-w-xl space-y-3 text-sm leading-relaxed">
        <p>
          「<strong className="font-semibold">{d.title}</strong>」をmd一覧から外し、ゴミ箱に移します。
        </p>
        <ul className="list-disc space-y-1 pl-5 text-muted">
          <li>
            このmdに貼られた付箋 <strong className="text-ink">{d.noteCount}件</strong> と、本文の
            <strong className="text-ink">{d.versionCount}版</strong> 分の履歴は消えずに残ります
          </li>
          <li>ゴミ箱からいつでも元に戻せます（付箋も元どおり表示されます）</li>
          <li>ゴミ箱を開けるのは owner だけです</li>
        </ul>
      </div>

      <div className="max-w-xl">
        <DeleteForm groupId={groupId} documentId={docId} title={d.title} />
      </div>
    </Page>
  );
}
