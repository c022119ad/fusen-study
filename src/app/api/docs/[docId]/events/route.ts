import { getCurrentUser } from "@/lib/authz";
import { getDocument } from "@/lib/documents";
import { AppError } from "@/lib/errors";
import { subscribe } from "@/lib/realtime";

export const dynamic = "force-dynamic";

/**
 * ドキュメントの変更を Server-Sent Events で知らせる。
 * 中身は送らず「変わった」ことだけを送り、画面側が自分の権限で読み直す。
 */
export async function GET(request: Request, { params }: { params: Promise<{ docId: string }> }) {
  const { docId } = await params;
  const user = await getCurrentUser();
  if (!user) return new Response("Unauthorized", { status: 401 });
  try {
    await getDocument(user.id, docId); // メンバーでなければ例外
  } catch (e) {
    if (e instanceof AppError) return new Response("Not Found", { status: 404 });
    throw e;
  }

  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream({
    async start(controller) {
      const send = (s: string) => {
        try {
          controller.enqueue(encoder.encode(s));
        } catch {
          cleanup();
        }
      };
      send("retry: 5000\n\n");
      const unsubscribe = await subscribe(docId, () => send("event: change\ndata: 1\n\n"));
      // 途中の機器に接続を切られないよう、定期的に空のコメントを送る
      const ping = setInterval(() => send(": ping\n\n"), 25_000);
      cleanup = () => {
        clearInterval(ping);
        unsubscribe();
        try {
          controller.close();
        } catch {}
      };
      request.signal.addEventListener("abort", () => cleanup());
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
