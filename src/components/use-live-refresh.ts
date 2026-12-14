"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

/**
 * 開いているドキュメントで誰かが付箋・返信・本文を変えたら、画面を読み直す。
 * 入力中の内容など画面の状態は消えない（サーバから受け取るデータだけが新しくなる）。
 */
export function useLiveRefresh(documentId: string) {
  const router = useRouter();
  const [live, setLive] = useState(false);
  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    const es = new EventSource(`/api/docs/${documentId}/events`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    es.onopen = () => setLive(true);
    es.onerror = () => setLive(false);
    es.addEventListener("change", () => {
      // 続けて届いたときは1回にまとめる
      clearTimeout(timer);
      timer = setTimeout(() => router.refresh(), 300);
    });
    return () => {
      clearTimeout(timer);
      es.close();
    };
  }, [documentId, router]);
  return live;
}
