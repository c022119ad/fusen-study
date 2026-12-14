"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { trashDocumentAction } from "@/app/actions";
import { ErrorText } from "@/components/ui";

export function DeleteForm({ groupId, documentId, title }: { groupId: string; documentId: string; title: string }) {
  const [state, action, pending] = useActionState(trashDocumentAction.bind(null, groupId, documentId), undefined);
  const [typed, setTyped] = useState("");
  const ok = typed.trim() === title.trim();

  return (
    <form action={action} className="space-y-4">
      <label className="block">
        <span className="text-sm">
          確認のため、mdのタイトル <strong className="font-semibold">{title}</strong> を入力してください
        </span>
        <input
          name="confirmTitle"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoComplete="off"
          className="mt-1 block w-full rounded-md border border-rule bg-sheet px-3 py-2 outline-none focus:border-fix"
        />
      </label>
      <ErrorText>{state?.error}</ErrorText>
      <div className="flex items-center gap-3">
        <button
          disabled={!ok || pending}
          className="rounded-md bg-fix px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40"
        >
          {pending ? "移動しています…" : "ゴミ箱に移す"}
        </button>
        <Link href={`/groups/${groupId}/docs/${documentId}`} className="text-sm text-muted hover:text-ink">
          やめる
        </Link>
      </div>
    </form>
  );
}
