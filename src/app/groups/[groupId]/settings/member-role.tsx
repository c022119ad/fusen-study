"use client";

import { useState, useTransition } from "react";
import { setMemberRoleAction } from "@/app/actions";

type Role = "owner" | "editor" | "member";

const LABEL: Record<Role, string> = {
  owner: "owner（管理者）",
  editor: "editor（mdを編集できる）",
  member: "メンバー",
};

export function MemberRole({
  groupId,
  userId,
  role,
  isSelf,
  lastOwner,
}: {
  groupId: string;
  userId: string;
  role: Role;
  isSelf: boolean;
  /** この人が唯一の owner か */
  lastOwner: boolean;
}) {
  const [value, setValue] = useState<Role>(role);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  function change(next: Role) {
    if (next === value) return;
    if (next === "owner" && !confirm("owner にすると、メンバーの管理、mdの削除、ゴミ箱の操作ができるようになります。よろしいですか？")) return;
    if (isSelf && value === "owner" && !confirm("自分が owner を降ります。この画面には戻れなくなります。よろしいですか？")) return;
    const prev = value;
    setValue(next);
    setError(undefined);
    start(async () => {
      const res = await setMemberRoleAction(groupId, userId, next);
      if (res?.error) {
        setValue(prev);
        setError(res.error);
      }
    });
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <select
        aria-label="ロール"
        value={value}
        disabled={pending || lastOwner}
        title={lastOwner ? "owner が1人だけなので変更できません" : undefined}
        onChange={(e) => change(e.target.value as Role)}
        className="rounded-md border border-rule bg-sheet px-2 py-1 text-sm disabled:opacity-60"
      >
        {(Object.keys(LABEL) as Role[]).map((r) => (
          <option key={r} value={r}>
            {LABEL[r]}
          </option>
        ))}
      </select>
      {lastOwner && <span className="text-xs text-muted">唯一の owner のため変更できません</span>}
      {error && (
        <span role="alert" className="max-w-xs text-right text-xs text-fix">
          {error}
        </span>
      )}
    </div>
  );
}
