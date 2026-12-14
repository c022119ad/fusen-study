/** mdの最初の h1 をタイトルにする。なければファイル名（拡張子なし） */
export function titleFromMarkdown(content: string, fileName?: string) {
  let inFence = false;
  for (const line of content.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const m = /^#\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) return m[1].trim();
  }
  if (fileName) return fileName.replace(/\.(md|markdown)$/i, "");
  return "無題";
}

export const MAX_DOC_BYTES = 1024 * 1024; // 1ファイル 1MB まで
