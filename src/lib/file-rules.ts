/**
 * 図や実験結果のファイルの決まりごと。ブラウザ（アップロード画面）とサーバの両方で使う。
 * 安全のための確認は必ずサーバでも行う（ブラウザ側の確認は使いやすさのため）。
 */

export type FileKind = "image" | "pdf" | "download";

type Rule = { mime: string; kind: FileKind };

/** 受け付ける拡張子。ここに足せば受け付ける種類を増やせる（HTML や JS などブラウザで実行され得るものは入れない） */
export const FILE_RULES: Record<string, Rule> = {
  png: { mime: "image/png", kind: "image" },
  jpg: { mime: "image/jpeg", kind: "image" },
  jpeg: { mime: "image/jpeg", kind: "image" },
  gif: { mime: "image/gif", kind: "image" },
  webp: { mime: "image/webp", kind: "image" },
  svg: { mime: "image/svg+xml", kind: "image" },
  pdf: { mime: "application/pdf", kind: "pdf" },
  csv: { mime: "text/csv; charset=utf-8", kind: "download" },
  tsv: { mime: "text/tab-separated-values; charset=utf-8", kind: "download" },
  txt: { mime: "text/plain; charset=utf-8", kind: "download" },
  json: { mime: "application/json", kind: "download" },
  ipynb: { mime: "application/x-ipynb+json", kind: "download" },
  py: { mime: "text/x-python; charset=utf-8", kind: "download" },
  xlsx: { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", kind: "download" },
};

const MB = 1024 * 1024;
/** 大きさの上限の既定値（サーバでは .env の MAX_FILE_MB などで変えられる） */
export const DEFAULT_LIMITS = { fileBytes: 20 * MB, setBytes: 200 * MB, setFiles: 500 };

export function extOf(path: string) {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

export function ruleFor(path: string): Rule | undefined {
  return Object.hasOwn(FILE_RULES, extOf(path)) ? FILE_RULES[extOf(path)] : undefined;
}

export function isMarkdown(path: string) {
  return /\.(md|markdown)$/i.test(path);
}

/** 無視するファイル（隠しファイル、OS が作るもの） */
export function isIgnored(path: string) {
  return path.split("/").some((seg) => seg.startsWith(".") || seg === "__MACOSX" || seg === "Thumbs.db" || seg === "desktop.ini");
}

/**
 * フォルダ内のパスとして正しいか確かめ、正規化したものを返す。正しくなければ null。
 * - Unicode は NFC にそろえる（Mac で作った日本語のファイル名対策）
 * - ".." や先頭の "/"、バックスラッシュ、制御文字、空の区切り、隠しファイルは不可
 */
export function normalizePath(raw: string): string | null {
  const p = raw.normalize("NFC");
  if (!p || p.length > 300) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(p)) return null;
  if (p.startsWith("/")) return null;
  const segs = p.split("/");
  if (segs.some((s) => s === "" || s === "." || s === ".." || s.startsWith(".") || s.length > 120)) return null;
  return segs.join("/");
}

/**
 * md の中のリンク（figs/a.png、./figs/a.png）を、フォルダ内のパスに直す。
 * mainPath は本文 md のパス（lec01.md、docs/lec01.md など）。フォルダの外に出るものや外部 URL は null。
 */
export function resolveRelative(mainPath: string, href: string): string | null {
  if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//") || href.startsWith("/") || href.startsWith("#")) return null;
  let target = href.split("#")[0].split("?")[0];
  try {
    target = decodeURIComponent(target);
  } catch {
    return null;
  }
  const base = mainPath.includes("/") ? mainPath.slice(0, mainPath.lastIndexOf("/")).split("/") : [];
  const out = [...base];
  for (const seg of target.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length === 0) return null; // 1回分のフォルダの外
      out.pop();
    } else out.push(seg);
  }
  return out.length ? normalizePath(out.join("/")) : null;
}

/** 表示用の大きさ */
export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < MB) return `${(n / 1024).toFixed(0)} KB`;
  const mb = n / MB;
  return Number.isInteger(mb) ? `${mb}MB` : `${mb.toFixed(1)} MB`;
}

/** md の中のリンク・画像の参照（http などの外部と、ページ内リンクは除く）。相対パスのまま返す */
export function linkedPaths(content: string) {
  const out: string[] = [];
  const re = /!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)|<img[^>]+src=["']([^"']+)["']/gi;
  for (const m of content.matchAll(re)) {
    const href = m[1] ?? m[2];
    if (href && !/^([a-z][a-z0-9+.-]*:|#|\/)/i.test(href)) out.push(href);
  }
  return out;
}
