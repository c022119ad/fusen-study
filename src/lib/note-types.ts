// サーバとブラウザの両方で使う付箋の型と表示名

export type NoteKind = "question" | "fix" | "note" | "homework";
export type NoteState = "open" | "done";

export type NoteView = {
  id: string;
  userId: string;
  authorName: string;
  type: NoteKind;
  status: NoteState;
  body: string;
  exact: string;
  prefix: string;
  suffix: string;
  headingPath: string[];
  versionNo: number;
  createdAt: string;
  mine: boolean;
  replies: ReplyView[];
};

export type ReplyView = {
  id: string;
  userId: string;
  authorName: string;
  body: string;
  createdAt: string;
  mine: boolean;
};

export const NOTE_KINDS: { type: NoteKind; label: string }[] = [
  { type: "question", label: "疑問" },
  { type: "fix", label: "修正" },
  { type: "note", label: "補足" },
  { type: "homework", label: "宿題" },
];

export const kindLabel = (t: NoteKind) => NOTE_KINDS.find((k) => k.type === t)!.label;

/** 種類ごとのステータス表示。補足はステータスを持たない */
export function statusLabel(t: NoteKind, s: NoteState): string | null {
  if (t === "question") return s === "open" ? "未解決" : "解決済み";
  if (t === "fix") return s === "open" ? "未対応" : "反映済み";
  if (t === "homework") return s === "open" ? "未完了" : "完了";
  return null;
}

export function statusActionLabel(t: NoteKind, s: NoteState): string | null {
  if (t === "question") return s === "open" ? "解決済みにする" : "未解決に戻す";
  if (t === "fix") return s === "open" ? "反映済みにする" : "未対応に戻す";
  if (t === "homework") return s === "open" ? "完了にする" : "未完了に戻す";
  return null;
}

/** 返信と一緒にステータスを進めるときの表示（「あわせて解決済みにする」など） */
export function resolveWithReplyLabel(t: NoteKind): string | null {
  const a = statusActionLabel(t, "open");
  return a ? `あわせて${a}` : null;
}

/** 入力の上限（サーバ側の検証と画面の maxLength で共通） */
export const LIMITS = {
  body: 4000,
  exact: 2000,
  context: 32,
} as const;
