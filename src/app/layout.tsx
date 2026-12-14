import type { Metadata } from "next";
import Link from "next/link";
import "katex/dist/katex.min.css";
import "./globals.css";
import { MathEnhancer } from "@/components/math-enhancer";
import { getCurrentUser } from "@/lib/authz";
import { ACCESS_LOGOUT_URL } from "@/lib/cf-access";

export const metadata: Metadata = {
  title: "付箋勉強会",
  description: "mdに付箋を貼って進める勉強会",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  return (
    <html lang="ja">
      <body className="min-h-dvh">
        <MathEnhancer />
        <header className="border-b border-rule bg-sheet">
          <div className="mx-auto flex max-w-5xl items-center justify-between px-5 py-3">
            <Link href="/groups" className="flex items-center gap-2 font-bold">
              <span aria-hidden className="flex gap-0.5">
                <span className="h-4 w-1.5 rounded-sm bg-question-bg ring-1 ring-question/40" />
                <span className="h-4 w-1.5 rounded-sm bg-fix-bg ring-1 ring-fix/40" />
                <span className="h-4 w-1.5 rounded-sm bg-note-bg ring-1 ring-note/40" />
              </span>
              付箋勉強会
            </Link>
            {user && (
              <div className="flex items-center gap-3 text-sm">
                <Link href="/profile" className="text-muted underline-offset-2 hover:text-ink hover:underline" title="表示名を変える">
                  {user.name}
                </Link>
                {/* ログアウトは Cloudflare 側のセッションを消す */}
                <a href={ACCESS_LOGOUT_URL} className="text-muted underline-offset-2 hover:text-ink hover:underline">
                  ログアウト
                </a>
              </div>
            )}
          </div>
        </header>
        {children}
      </body>
    </html>
  );
}
