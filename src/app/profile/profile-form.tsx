"use client";

import { useActionState } from "react";
import { updateProfileAction } from "@/app/actions";
import { Button, ErrorText } from "@/components/ui";

export function ProfileForm({ name }: { name: string }) {
  const [state, action, pending] = useActionState(updateProfileAction, undefined);
  return (
    <form action={action} className="space-y-2">
      <label htmlFor="display-name" className="text-sm font-semibold">
        表示名
      </label>
      <p className="text-xs text-muted">付箋や返信に出る名前です。最初はメールアドレスの @ の前になっています。</p>
      <div className="flex gap-2">
        <input
          id="display-name"
          name="name"
          required
          maxLength={40}
          defaultValue={name}
          className="min-w-0 flex-1 rounded-md border border-rule bg-sheet px-3 py-2 outline-none focus:border-accent"
        />
        <Button disabled={pending}>{pending ? "保存中…" : "保存"}</Button>
      </div>
      {state?.ok && (
        <p className="text-sm text-muted" role="status">
          {state.ok}
        </p>
      )}
      <ErrorText>{state?.error}</ErrorText>
    </form>
  );
}
