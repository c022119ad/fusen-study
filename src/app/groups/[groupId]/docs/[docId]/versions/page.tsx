import { diffLines } from "diff";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Page, PageTitle } from "@/components/ui";
import { requireUserOrRedirect } from "@/lib/authz";
import { getVersionContent, listVersions } from "@/lib/documents";
import { orNotFound } from "@/lib/errors";
import { RestoreButton } from "./restore-button";

type Row = { kind: "add" | "del" | "same" | "skip"; text: string };

/** 行単位の差分。変更のない部分は前後3行だけ残して畳む */
function buildDiff(before: string, after: string): Row[] {
  const rows: Row[] = [];
  for (const part of diffLines(before, after)) {
    const lines = part.value.replace(/\n$/, "").split("\n");
    const kind = part.added ? "add" : part.removed ? "del" : "same";
    for (const text of lines) rows.push({ kind, text });
  }
  const keep = rows.map(() => false);
  rows.forEach((r, i) => {
    if (r.kind === "same") return;
    for (let j = Math.max(0, i - 3); j <= Math.min(rows.length - 1, i + 3); j++) keep[j] = true;
  });
  const out: Row[] = [];
  let skipped = 0;
  rows.forEach((r, i) => {
    if (keep[i]) {
      if (skipped) out.push({ kind: "skip", text: `${skipped}行 変更なし` });
      skipped = 0;
      out.push(r);
    } else skipped++;
  });
  if (skipped) out.push({ kind: "skip", text: `${skipped}行 変更なし` });
  return out;
}

export default async function VersionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ groupId: string; docId: string }>;
  searchParams: Promise<{ v?: string }>;
}) {
  const { groupId, docId } = await params;
  const base = `/groups/${groupId}/docs/${docId}`;
  const user = await requireUserOrRedirect(`${base}/versions`);
  const { doc, role, versions } = await orNotFound(listVersions(user.id, docId));
  if (doc.groupId !== groupId) notFound();

  const requested = Number((await searchParams).v);
  const selected = versions.find((v) => v.versionNo === requested) ?? versions[0];
  const current = await getVersionContent(user.id, docId, selected.versionNo);
  const previous = selected.versionNo > 1 ? await getVersionContent(user.id, docId, selected.versionNo - 1) : "";
  const rows = buildDiff(previous, current);
  const canRestore = (role === "owner" || role === "editor") && selected.versionNo !== doc.latestVersion;

  return (
    <Page wide>
      <PageTitle back={{ href: base, label: doc.title }}>版履歴</PageTitle>

      <div className="grid gap-8 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <nav aria-label="版の一覧">
          <ol className="divide-y divide-rule border-y border-rule text-sm">
            {versions.map((v) => {
              const active = v.versionNo === selected.versionNo;
              return (
                <li key={v.versionNo}>
                  <Link
                    href={`${base}/versions?v=${v.versionNo}`}
                    aria-current={active ? "page" : undefined}
                    className={`block px-2 py-2 ${active ? "bg-accent-soft" : "hover:bg-sheet"}`}
                  >
                    <span className="flex items-baseline justify-between gap-2">
                      <span className={`font-semibold ${active ? "text-accent" : ""}`}>
                        版{v.versionNo}
                        {v.versionNo === doc.latestVersion && <span className="ml-1 text-xs font-normal text-muted">最新</span>}
                      </span>
                      <span className="text-xs text-muted">{v.createdAt.toLocaleDateString("ja-JP")}</span>
                    </span>
                    <span className="block truncate text-xs text-muted">
                      {v.authorName}
                      {v.message && `：${v.message}`}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ol>
        </nav>

        <section className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold">
                版{selected.versionNo}
                {selected.versionNo > 1 ? ` の変更（版${selected.versionNo - 1} との差分）` : "（最初の版）"}
              </h2>
              <p className="text-xs text-muted">
                {selected.authorName}、{selected.createdAt.toLocaleString("ja-JP")}
                {selected.message && `、${selected.message}`}
              </p>
            </div>
            {canRestore && (
              <RestoreButton
                groupId={groupId}
                documentId={docId}
                versionNo={selected.versionNo}
                baseVersion={doc.latestVersion}
              />
            )}
          </div>

          {rows.every((r) => r.kind === "same" || r.kind === "skip") && selected.versionNo > 1 ? (
            <p className="rounded-md border border-rule bg-sheet px-4 py-6 text-center text-sm text-muted">
              本文の変更はありません（付箋の反映だけの保存など）
            </p>
          ) : (
            <div className="overflow-x-auto rounded-md border border-rule bg-sheet font-mono text-xs leading-relaxed">
              {rows.map((r, i) =>
                r.kind === "skip" ? (
                  <div key={i} className="border-y border-rule bg-paper px-3 py-1 text-center text-muted">
                    ⋯ {r.text}
                  </div>
                ) : (
                  <div
                    key={i}
                    className={`flex whitespace-pre-wrap break-all ${
                      r.kind === "add" ? "bg-[#e3f4e6]" : r.kind === "del" ? "bg-fix-bg text-[#8a2c2c]" : ""
                    }`}
                  >
                    <span aria-hidden className="w-6 shrink-0 select-none text-center text-muted">
                      {r.kind === "add" ? "+" : r.kind === "del" ? "−" : ""}
                    </span>
                    <span className="sr-only">{r.kind === "add" ? "追加: " : r.kind === "del" ? "削除: " : ""}</span>
                    <span className="min-w-0 pr-3">{r.text || " "}</span>
                  </div>
                ),
              )}
            </div>
          )}
        </section>
      </div>
    </Page>
  );
}
