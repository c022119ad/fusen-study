import Link from "next/link";
import { notFound } from "next/navigation";
import { DocReader } from "@/components/doc-reader";
import { MarkdownView } from "@/components/markdown";
import { requireUserOrRedirect } from "@/lib/authz";
import { getDocument } from "@/lib/documents";
import { orNotFound } from "@/lib/errors";
import { documentAssets } from "@/lib/files";
import { getGroupForMember } from "@/lib/groups";
import { listNotes } from "@/lib/notes";

export default async function DocPage({
  params,
  searchParams,
}: {
  params: Promise<{ groupId: string; docId: string }>;
  searchParams: Promise<{ view?: string }>;
}) {
  const { groupId, docId } = await params;
  const mode = (await searchParams).view === "all" ? "all" : "me";
  const base = `/groups/${groupId}/docs/${docId}`;
  const user = await requireUserOrRedirect(base);
  const { doc, role } = await orNotFound(getDocument(user.id, docId));
  if (doc.groupId !== groupId) notFound();
  const { group } = await getGroupForMember(user.id, groupId);
  const notes = await listNotes(user.id, docId, mode);
  const assets = await documentAssets(groupId, doc.path);
  const dir = doc.path.includes("/") ? doc.path.slice(0, doc.path.lastIndexOf("/")) : "";
  // 本文に h1 があればそれを見出しとして使い、重複して表示しない
  const hasH1 = /^#\s/m.test(doc.content);

  return (
    <main className="mx-auto w-full max-w-[72rem] px-5 py-10 xl:max-w-[86rem]">
      <DocReader
        baseHref={base}
        documentId={doc.id}
        versionNo={doc.latestVersion}
        notes={notes}
        role={role}
        mode={mode}
        header={
          <div className="mb-8">
            <div className="flex items-center justify-between gap-3">
              <Link
                href={dir ? `/groups/${groupId}?dir=${encodeURIComponent(dir)}` : `/groups/${groupId}`}
                className="text-sm text-muted hover:text-ink"
              >
                ← {group.name}
                {dir && ` / ${dir}`}
              </Link>
              {(role === "owner" || role === "editor") && (
                <Link
                  href={`${base}/edit`}
                  className="rounded-md border border-rule bg-sheet px-3 py-1 text-sm font-semibold hover:border-muted"
                >
                  修正
                </Link>
              )}
            </div>
            <h1 className={hasH1 ? "sr-only" : "mt-1 text-2xl font-bold"}>{doc.title}</h1>
            <p className="mt-1 text-xs text-muted">
              <span className="font-mono">{doc.path}</span>、版{doc.latestVersion}、{doc.updatedAt.toLocaleDateString("ja-JP")} 更新、
              <Link href={`${base}/notes`} className="underline-offset-2 hover:text-ink hover:underline">
                付箋一覧
              </Link>
              {"、"}
              <Link href={`${base}/versions`} className="underline-offset-2 hover:text-ink hover:underline">
                版履歴
              </Link>
              {role === "owner" && (
                <>
                  {"、"}
                  <Link href={`${base}/delete`} className="underline-offset-2 hover:text-fix hover:underline">
                    このmdを削除
                  </Link>
                </>
              )}
            </p>
          </div>
        }
      >
        <MarkdownView content={doc.content} assets={assets} />
      </DocReader>
    </main>
  );
}
