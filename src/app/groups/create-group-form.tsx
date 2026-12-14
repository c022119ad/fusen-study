"use client";

import { useActionState } from "react";
import { createGroupAction } from "../actions";
import { Button, ErrorText } from "@/components/ui";

export function CreateGroupForm() {
  const [state, action, pending] = useActionState(createGroupAction, undefined);
  return (
    <form action={action} className="space-y-2">
      <label htmlFor="group-name" className="text-sm font-semibold">
        新しい勉強会
      </label>
      <div className="flex gap-2">
        <input
          id="group-name"
          name="name"
          required
          maxLength={100}
          placeholder="例: Web認証勉強会"
          className="min-w-0 flex-1 rounded-md border border-rule bg-sheet px-3 py-2 outline-none focus:border-accent"
        />
        <Button disabled={pending}>作成</Button>
      </div>
      <ErrorText>{state?.error}</ErrorText>
    </form>
  );
}
