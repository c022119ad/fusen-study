"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { restoreFileAction } from "@/app/actions";

/** 履歴にある中身に戻す */
export function RestoreFileButton({ groupId, path, sha }: { groupId: string; path: string; sha: string }) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await restoreFileAction(groupId, path, sha);
            if (!r.ok) setError(r.error);
            else router.refresh();
          })
        }
        className="rounded-md border border-rule bg-sheet px-2 py-0.5 text-xs hover:border-muted disabled:opacity-50"
      >
        この中身に戻す
      </button>
      {error && <span className="text-xs text-fix">{error}</span>}
    </span>
  );
}
