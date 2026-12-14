import type { ComponentProps } from "react";
import Markdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeSlug from "rehype-slug";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { resolveRelative, ruleFor } from "@/lib/file-rules";
import { katexOptions } from "@/lib/katex-options";
import { rehypeSourceLines } from "@/lib/rehype-source-lines";
import { remarkMathCompat } from "@/lib/remark-math-compat";

/**
 * md内のHTMLは GitHub と同じ範囲だけ許可する（<a id>、<br>、<details> など）。
 * <script> や onclick などの危険なものはすべて取り除く。
 *
 * id と name には GitHub と同じく "user-content-" が付く（ページ側の要素と衝突させないため）。
 * そのぶん、ページ内リンク（#s2 など）は下の Anchor で同じ接頭辞を付けて合わせる。
 */
const PREFIX = "user-content-";

const schema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    // 数式のコード（remark-math が付けるクラス）を残す
    code: [...(defaultSchema.attributes?.code ?? []), ["className", /^language-./, "math-inline", "math-display"]],
  },
};

/** 修正モードのプレビュー用: 行番号（data-line）も残す */
const lineSchema = {
  ...schema,
  attributes: { ...schema.attributes, "*": [...(defaultSchema.attributes?.["*"] ?? []), "dataLine"] },
};

/**
 * 勉強会のツリーにある図やファイル。md の中の相対パスは、md の置き場所（mainPath）から探す。
 * base は /api/groups/<勉強会ID>/tree、files はツリーのパス → 中身のハッシュ（キャッシュの目印）。
 */
export type DocAssets = {
  base: string;
  mainPath: string | null;
  files: Record<string, string>;
  /** ツリーの md のパス → 開くページの URL（md どうしのリンク用） */
  docs?: Record<string, string>;
};

function fileUrl(assets: DocAssets, path: string) {
  return `${assets.base}/${path.split("/").map(encodeURIComponent).join("/")}?h=${assets.files[path]}`;
}

/** md の中の相対パスを、ツリーのファイルの URL に直す。無ければ null */
function resolveAsset(assets: DocAssets | undefined, href: string | undefined) {
  if (!assets?.mainPath || !href) return null;
  const path = resolveRelative(assets.mainPath, href);
  if (!path || !Object.hasOwn(assets.files, path)) return null;
  return { path, url: fileUrl(assets, path) };
}

function makeAnchor(assets?: DocAssets) {
  return function Anchor({ href, ...props }: ComponentProps<"a">) {
    if (href?.startsWith("#") && href.length > 1 && !href.startsWith(`#${PREFIX}`)) {
      href = `#${PREFIX}${href.slice(1)}`;
    }
    // ほかの md へのリンク（[第2回](lec02.md) など）は、その資料のページへ
    if (assets?.mainPath && assets.docs && href && !/^[a-z]+:/i.test(href)) {
      const [p, hash] = href.split("#");
      const md = p ? resolveRelative(assets.mainPath, p) : null;
      if (md && Object.hasOwn(assets.docs, md)) return <a href={assets.docs[md] + (hash ? `#${hash}` : "")} {...props} />;
    }
    // ツリーのファイルへのリンク（[結果](results/a.pdf) など）
    const file = resolveAsset(assets, href);
    if (file) {
      const kind = ruleFor(file.path)?.kind;
      return kind === "download" ? (
        <a href={file.url} download {...props} />
      ) : (
        <a href={file.url} target="_blank" rel="noopener" {...props} />
      );
    }
    const external = href ? /^https?:\/\//.test(href) : false;
    return <a href={href} {...props} {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})} />;
  };
}

/**
 * 画像。外部のURL（https://…）はそのまま表示する。
 * 相対パスの画像（figs/a.png など）は、md の置き場所から勉強会のツリーを探して表示し、
 * 見つからなければ代わりに説明文（alt）を入れた枠を出す。
 * 枠の中の文字は付箋の位置計算に含めない（data-anchor-skip）。
 */
function makeImage(assets?: DocAssets) {
  return function Image({ src, alt, ...props }: ComponentProps<"img">) {
    const url = typeof src === "string" ? src : "";
    if (/^https?:\/\//.test(url)) {
      // eslint-disable-next-line @next/next/no-img-element
      return <img src={url} alt={alt ?? ""} loading="lazy" {...props} />;
    }
    const file = resolveAsset(assets, url);
    if (file && ruleFor(file.path)?.kind === "image") {
      return (
        // クリックしても別のページには移らない（読んでいる途中にうっかり押しても大丈夫なように）
        <span className="md-figure">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={file.url} alt={alt ?? ""} loading="lazy" {...props} />
        </span>
      );
    }
    const label = assets?.mainPath ? "図が見つかりません" : "図（画像はまだ表示できません）";
    return (
      <span data-anchor-skip="" className="md-figure-missing" role="img" aria-label={alt ? `図: ${alt}` : "図"}>
        <span className="md-figure-missing-label">{label}</span>
        {alt && <span className="md-figure-missing-alt">{alt}</span>}
        {url && <span className="md-figure-missing-path">{url}</span>}
      </span>
    );
  };
}

/**
 * md本文の表示。閲覧・修正モードのプレビューで共通に使う。
 * - 数式: $...$、$$...$$、$`...`$、```math を KaTeX で描画（\href などは無効。設定は lib/katex-options.ts）
 * - 見出しに GitHub と同じ規則で id を付けるので、[2章へ](#2章-認証) のようなリンクも動く
 * - assets を渡すと、md の中の相対パスを勉強会のツリーのファイルに直す
 */
export function MarkdownView({
  content,
  assets,
  sourceLines = false,
}: {
  content: string;
  assets?: DocAssets;
  /** ブロックに md の行番号（data-line）を付ける。修正モードのプレビューでスクロールを合わせるのに使う */
  sourceLines?: boolean;
}) {
  return (
    <article className="prose-md">
      <Markdown
        remarkPlugins={[remarkGfm, remarkMath, remarkMathCompat]}
        rehypePlugins={[
          rehypeRaw,
          ...(sourceLines ? [rehypeSourceLines] : []),
          rehypeSlug,
          [rehypeSanitize, sourceLines ? lineSchema : schema],
          // 数式は無害化のあとに描画する（KaTeX の出力を消さないため）。設定は資料ごとに新しく作る（\newcommand を資料の中だけで有効にする）
          [rehypeKatex, katexOptions()],
        ]}
        components={{ a: makeAnchor(assets), img: makeImage(assets) }}
      >
        {content}
      </Markdown>
    </article>
  );
}
