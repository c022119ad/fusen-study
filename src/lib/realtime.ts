import "server-only";
import pg from "pg";

/**
 * DBの変更通知（LISTEN doc_changes）を1本の接続で受け、
 * そのドキュメントを開いている画面（SSE）へ配る。
 */
type Listener = () => void;

type Hub = {
  subs: Map<string, Set<Listener>>;
  client: pg.Client | null;
  connecting: Promise<void> | null;
};

const g = globalThis as unknown as { realtimeHub?: Hub };
const hub: Hub = (g.realtimeHub ??= { subs: new Map(), client: null, connecting: null });

function connect(): Promise<void> {
  if (hub.client) return Promise.resolve();
  if (hub.connecting) return hub.connecting;
  hub.connecting = (async () => {
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    client.on("notification", (msg) => {
      if (msg.channel !== "doc_changes" || !msg.payload) return;
      hub.subs.get(msg.payload)?.forEach((fn) => fn());
    });
    const reset = () => {
      if (hub.client === client) hub.client = null;
      client.removeAllListeners();
      client.end().catch(() => {});
      // 見ている人がいれば、少し待ってからつなぎ直す
      if (hub.subs.size > 0) setTimeout(() => connect().catch(() => {}), 3000);
    };
    client.on("error", reset);
    client.on("end", reset);
    await client.connect();
    await client.query("LISTEN doc_changes");
    hub.client = client;
  })().finally(() => {
    hub.connecting = null;
  });
  return hub.connecting;
}

/** ドキュメントの変更を購読する。戻り値の関数で解除する */
export async function subscribe(documentId: string, fn: Listener): Promise<() => void> {
  let set = hub.subs.get(documentId);
  if (!set) hub.subs.set(documentId, (set = new Set()));
  set.add(fn);
  await connect();
  return () => {
    set!.delete(fn);
    if (set!.size === 0) hub.subs.delete(documentId);
  };
}
