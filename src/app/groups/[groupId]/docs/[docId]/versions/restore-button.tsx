"use client";

import { useState, useTransition } from "react";
import { restoreVersionAction } from "@/app/actions";

export function RestoreButton({
  groupId,
  documentId,
  versionNo,
  baseVersion,
}: {
  groupId: string;
  documentId: string;
  versionNo: number;
  baseVersion: number;
}) {
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-col items-end gap-1">
      <button
        disabled={pending}
        onClick={() => {
          if (!confirm(`版${versionNo}の内容で、新しい版${baseVersion + 1}を作ります。今の版${baseVersion}も履歴に残ります。よろしいですか？`)) return;
          setError(undefined);
          start(async () => {
            const res = await restoreVersionAction(groupId, documentId, versionNo, baseVersion);
            if (res?.error) setError(res.error);
          });
        }}
        className="rounded-md border border-rule bg-sheet px-3 py-1.5 text-sm font-semibold hover:border-muted disabled:opacity-50"
      >
        {pending ? "戻しています…" : `この版（版${versionNo}）に戻す`}
      </button>
      {error && <span role="alert" className="text-xs text-fix">{error}</span>}
    </div>
  );
}
