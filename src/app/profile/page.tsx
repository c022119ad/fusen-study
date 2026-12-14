import { Page, PageTitle } from "@/components/ui";
import { requireUserOrRedirect } from "@/lib/authz";
import { ProfileForm } from "./profile-form";

/** 自分の表示名。メールアドレスは Cloudflare の認証で決まるので、ここでは変えられない */
export default async function ProfilePage() {
  const user = await requireUserOrRedirect();
  return (
    <Page>
      <PageTitle back={{ href: "/groups", label: "勉強会" }}>自分の情報</PageTitle>
      <dl className="mb-8 text-sm">
        <dt className="text-muted">メールアドレス（Cloudflare の認証で使っているもの）</dt>
        <dd className="mt-1 font-mono">{user.email}</dd>
      </dl>
      <div className="max-w-md">
        <ProfileForm name={user.name} />
      </div>
    </Page>
  );
}
