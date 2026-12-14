import Link from "next/link";
import { Page, PageTitle } from "@/components/ui";
import { canEdit, requireUserOrRedirect } from "@/lib/authz";
import { orNotFound } from "@/lib/errors";
import { formatBytes, ruleFor } from "@/lib/file-rules";
import { getGroupForMember } from "@/lib/groups";
import { fileHistory } from "@/lib/tree";
import { RestoreFileButton } from "./restore-file-button";

const ACTION: Record<"put" | "delete" | "move", string> = { put: "置いた", delete: "消した", move: "移した" };

/** ツリーのファイル1つの履歴（置いた・消した・移した）。前の中身を見たり、戻したりできる */
export default async function FileHistoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ groupId: string }>;
  searchParams: Promise<{ path?: string }>;
}) {
  const { groupId } = await params;
  const raw = (await searchParams).path;
  const path = typeof raw === "string" ? raw : "";
  const user = await requireUserOrRedirect(`/groups/${groupId}/history?path=${encodeURIComponent(path)}`);
  const { group } = await orNotFound(getGroupForMember(user.id, groupId));
  const h = await orNotFound(fileHistory(user.id, groupId, path));
  const dir = h.path.includes("/") ? h.path.slice(0, h.path.lastIndexOf("/")) : "";
  const back = dir ? `/groups/${groupId}?dir=${encodeURIComponent(dir)}` : `/groups/${groupId}`;
  const url = (sha: string) =>
    `/api/groups/${groupId}/tree/${h.path.split("/").map(encodeURIComponent).join("/")}?sha=${sha}`;
  const image = ruleFor(h.path)?.kind === "image";
  const editable = canEdit(h.role);

  return (
    <Page wide>
      <PageTitle back={{ href: back, label: dir ? `${group.name} / ${dir}` : group.name }}>
        <span className="font-mono text-xl">{h.path}</span> の履歴
      </PageTitle>
      {!h.current && (
        <p className="mb-4 rounded-md bg-sheet px-4 py-2 text-sm">今は消されています。下の履歴から戻せます。</p>
      )}
      <ol className="divide-y divide-rule border-y border-rule">
        {h.rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-start gap-4 py-3">
            <div className="w-44 shrink-0 text-sm">
              <div className="font-semibold">
                {ACTION[r.action]}
                {r.sha256 && r.sha256 === h.current && r.id === h.rows.find((x) => x.sha256)?.id && (
                  <span className="ml-2 rounded bg-accent-soft px-1.5 text-xs font-normal">今の中身</span>
                )}
              </div>
              <div className="text-xs text-muted">
                {r.userName ?? "（不明）"}、{r.at.toLocaleString("ja-JP")}
              </div>
              {r.fromPath && <div className="text-xs text-muted">元の場所: {r.fromPath}</div>}
              {!r.sha256 && r.action === "move" && <div className="text-xs text-muted">ほかの場所へ移しました</div>}
            </div>
            {r.sha256 && (
              <div className="flex min-w-0 flex-1 flex-wrap items-start gap-3">
                {image ? (
                  <a href={url(r.sha256)} target="_blank" rel="noopener">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={url(r.sha256)} alt={`${h.path}（${r.at.toLocaleString("ja-JP")}）`} className="max-h-32 rounded border border-rule bg-white" />
                  </a>
                ) : (
                  <a href={url(r.sha256)} className="text-sm text-accent underline" target="_blank" rel="noopener">
                    開く
                  </a>
                )}
                <span className="text-xs text-muted">{r.size !== null && formatBytes(r.size)}</span>
                {editable && r.sha256 !== h.current && <RestoreFileButton groupId={groupId} path={h.path} sha={r.sha256} />}
              </div>
            )}
          </li>
        ))}
      </ol>
      <p className="mt-3 text-xs text-muted">
        md の版の履歴は、資料のページの「版履歴」から見られます。<Link href={back} className="underline">フォルダに戻る</Link>
      </p>
    </Page>
  );
}
