// KaTeX の CSS（layout.tsx で読み込む katex/dist/katex.min.css）と、
// 本文の数式を描く rehype-katex が使う KaTeX の版が同じか確かめる。
// 版が違うと、上付き・下付きの添え字が普通の大きさで表示されるなど、数式の見た目が崩れる。
// npm run build の前に自動で実行される（package.json の prebuild）。
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const version = (p) => JSON.parse(readFileSync(p, "utf8")).version;

const top = require.resolve("katex/package.json");
const css = version(top);

// rehype-katex の場所から katex を探す（入れ子の node_modules があればそちらが使われる）
const rehype = fileURLToPath(import.meta.resolve("rehype-katex"));
const used = version(createRequire(rehype).resolve("katex/package.json"));

if (used !== css) {
  console.error(`KaTeX の版が一致しません: CSS は ${css}、本文の描画は ${used}`);
  console.error("package.json の katex を rehype-katex が使う版にそろえ、npm install し直してください。");
  process.exit(1);
}
console.log(`KaTeX ${css}（CSS と本文の描画で一致）`);
