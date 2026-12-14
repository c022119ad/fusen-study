import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

export function Page({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return <main className={`mx-auto w-full px-5 py-10 ${wide ? "max-w-5xl" : "max-w-3xl"}`}>{children}</main>;
}

export function PageTitle({ children, back }: { children: ReactNode; back?: { href: string; label: string } }) {
  return (
    <div className="mb-8">
      {back && (
        <Link href={back.href} className="text-sm text-muted hover:text-ink">
          ← {back.label}
        </Link>
      )}
      <h1 className="mt-1 text-2xl font-bold leading-snug">{children}</h1>
    </div>
  );
}

export function Field({ label, hint, ...props }: { label: string; hint?: string } & ComponentProps<"input">) {
  return (
    <label className="block">
      <span className="text-sm font-semibold">{label}</span>
      <input
        {...props}
        className="mt-1 block w-full rounded-md border border-rule bg-sheet px-3 py-2 text-base outline-none focus:border-accent"
      />
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

export function Button({
  variant = "primary",
  className = "",
  ...props
}: { variant?: "primary" | "quiet" } & ComponentProps<"button">) {
  const base = "inline-flex items-center justify-center rounded-md px-4 py-2 text-sm font-semibold disabled:opacity-50";
  const look =
    variant === "primary"
      ? "bg-accent text-white hover:bg-[#263f93]"
      : "border border-rule bg-sheet text-ink hover:border-muted";
  return <button {...props} className={`${base} ${look} ${className}`} />;
}

export function ErrorText({ children }: { children?: ReactNode }) {
  if (!children) return null;
  return (
    <p role="alert" className="rounded-md bg-fix-bg px-3 py-2 text-sm text-fix">
      {children}
    </p>
  );
}

/** 付箋の件数を、本の小口から出ている付箋のように見せる */
export function NoteTabs({
  question,
  fix,
  note,
  homework = 0,
  row = false,
}: {
  question: number;
  fix: number;
  note: number;
  homework?: number;
  /** 横に並べる（ファイル一覧の行） */
  row?: boolean;
}) {
  const tabs = [
    { n: question, label: "未解決の疑問", short: "疑問", cls: "bg-question-bg text-question" },
    { n: fix, label: "未対応の修正", short: "修正", cls: "bg-fix-bg text-fix" },
    { n: note, label: "補足", short: "補足", cls: "bg-note-bg text-note" },
    { n: homework, label: "未完了の宿題", short: "宿題", cls: "bg-homework-bg text-homework" },
  ].filter((t) => t.n > 0);
  if (tabs.length === 0) return <span className="text-xs text-muted">付箋なし</span>;
  return (
    <span className={row ? "flex flex-wrap justify-end gap-1" : "flex flex-col items-end gap-1"}>
      {tabs.map((t) => (
        <span
          key={t.short}
          title={`${t.label} ${t.n}件`}
          className={`${row ? "rounded-sm px-2" : "rounded-l-sm pl-2 pr-3"} py-0.5 text-xs font-semibold ${t.cls}`}
        >
          {t.short} {t.n}
        </span>
      ))}
    </span>
  );
}
