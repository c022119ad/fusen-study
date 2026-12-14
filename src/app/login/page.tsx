import { redirect } from "next/navigation";
import { Page, PageTitle } from "@/components/ui";
import { getCurrentUser } from "@/lib/authz";
import { ACCESS_LOGOUT_URL, accessConfig } from "@/lib/cf-access";

export const dynamic = "force-dynamic";

/**
 * Cloudflare の認証を通っていないときに出す案内。
 * ログインは Cloudflare Access に任せているので、このアプリにはパスワードのログイン画面はない。
 */
export default async function LoginPage() {
  if (await getCurrentUser()) redirect("/groups");
  const configured = accessConfig() !== null;
  return (
    <Page>
      <div className="max-w-lg">
        <PageTitle>ログインできませんでした</PageTitle>
        {configured ? (
          <div className="space-y-3 text-sm">
            <p>このアプリには、Cloudflare の認証を通して公開されている URL から入ってください。</p>
            <p className="text-muted">
              正しい URL で開いているのにこの画面になる場合は、Cloudflare のログインの期限が切れている可能性があります。
              一度ログアウトしてから、開き直してください。
            </p>
            <p>
              <a href={ACCESS_LOGOUT_URL} className="text-accent underline-offset-2 hover:underline">
                Cloudflare からログアウトする
              </a>
            </p>
          </div>
        ) : (
          <p className="text-sm">
            Cloudflare の認証の設定がまだありません。管理者は .env に CF_ACCESS_TEAM_DOMAIN（チーム名）を設定してください
            （docs/operations.md の「Cloudflare の認証」）。
          </p>
        )}
      </div>
    </Page>
  );
}
