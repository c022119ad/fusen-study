import Link from "next/link";
import { Page, PageTitle } from "@/components/ui";

export default function NotFound() {
  return (
    <Page>
      <PageTitle>ページが見つかりません</PageTitle>
      <p className="text-muted">
        URLが間違っているか、このページを見る権限がありません。{" "}
        <Link href="/groups" className="text-accent underline">
          勉強会一覧に戻る
        </Link>
      </p>
    </Page>
  );
}
