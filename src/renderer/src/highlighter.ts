// Lazily created shiki highlighter with dual (light/dark) cyberpunk-friendly themes.

import { createHighlighterCore } from "shiki/core";
import type { HighlighterCore, LanguageInput } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { fenceLanguage } from "../../shared/languages";

/** Grammars, each loaded the first time something uses it. */
const GRAMMARS: Readonly<Record<string, LanguageInput>> = {
  bash: () => import("shiki/langs/bash.mjs"),
  bat: () => import("shiki/langs/bat.mjs"),
  c: () => import("shiki/langs/c.mjs"),
  clojure: () => import("shiki/langs/clojure.mjs"),
  cmake: () => import("shiki/langs/cmake.mjs"),
  cpp: () => import("shiki/langs/cpp.mjs"),
  csharp: () => import("shiki/langs/csharp.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  dart: () => import("shiki/langs/dart.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  docker: () => import("shiki/langs/docker.mjs"),
  elixir: () => import("shiki/langs/elixir.mjs"),
  erlang: () => import("shiki/langs/erlang.mjs"),
  fsharp: () => import("shiki/langs/fsharp.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  graphql: () => import("shiki/langs/graphql.mjs"),
  groovy: () => import("shiki/langs/groovy.mjs"),
  haskell: () => import("shiki/langs/haskell.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  ini: () => import("shiki/langs/ini.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsonc: () => import("shiki/langs/jsonc.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  julia: () => import("shiki/langs/julia.mjs"),
  kotlin: () => import("shiki/langs/kotlin.mjs"),
  less: () => import("shiki/langs/less.mjs"),
  lua: () => import("shiki/langs/lua.mjs"),
  make: () => import("shiki/langs/make.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  nix: () => import("shiki/langs/nix.mjs"),
  "objective-c": () => import("shiki/langs/objective-c.mjs"),
  "objective-cpp": () => import("shiki/langs/objective-cpp.mjs"),
  ocaml: () => import("shiki/langs/ocaml.mjs"),
  perl: () => import("shiki/langs/perl.mjs"),
  php: () => import("shiki/langs/php.mjs"),
  powershell: () => import("shiki/langs/powershell.mjs"),
  proto: () => import("shiki/langs/proto.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  r: () => import("shiki/langs/r.mjs"),
  ruby: () => import("shiki/langs/ruby.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  scala: () => import("shiki/langs/scala.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  svelte: () => import("shiki/langs/svelte.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  terraform: () => import("shiki/langs/terraform.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  vue: () => import("shiki/langs/vue.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  zig: () => import("shiki/langs/zig.mjs"),
};

const THEME_OPTIONS = {
  themes: { dark: "laserwave", light: "catppuccin-latte" },
  defaultColor: false,
  // Leaves minified lines plain; tokenizing them would freeze the window.
  tokenizeMaxLineLength: 5_000,
} as const;

/** Longer files stay plain, since tokenizing blocks the window. */
const MAX_FILE_LENGTH = 500_000;

let highlighter: Promise<HighlighterCore> | undefined;

/** Loads the highlighter with a language's grammar; `lang` is "text" for unknown languages. */
async function load(name: string): Promise<{ instance: HighlighterCore; lang: string }> {
  highlighter ??= createHighlighterCore({
    themes: [import("shiki/themes/laserwave.mjs"), import("shiki/themes/catppuccin-latte.mjs")],
    // The JavaScript regex engine avoids loading WebAssembly under the renderer's CSP.
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  });
  const instance = await highlighter;
  if (!Object.hasOwn(GRAMMARS, name)) return { instance, lang: "text" };
  await instance.loadLanguage(GRAMMARS[name]);
  return { instance, lang: name };
}

/**
 * Highlights code to HTML whose token colors switch with the active theme via CSS variables.
 *
 * @param code Source text.
 * @param lang Fence language; unknown languages render as plain text.
 * @returns Shiki HTML (a `<pre class="shiki">` element) with escaped content.
 */
export async function highlight(code: string, lang: string): Promise<string> {
  const loaded = await load(fenceLanguage(lang));
  return loaded.instance.codeToHtml(code, { ...THEME_OPTIONS, lang: loaded.lang });
}

/**
 * Highlights a file, to show inside a `shiki` element.
 *
 * @param code Source text.
 * @param lang Language from `languageForPath`.
 * @returns Escaped HTML with a newline between lines, or undefined when the file is too long to highlight.
 */
export async function highlightFile(code: string, lang: string): Promise<string | undefined> {
  if (code.length > MAX_FILE_LENGTH) return undefined;
  const loaded = await load(lang);
  return loaded.instance
    .codeToHtml(code, { ...THEME_OPTIONS, lang: loaded.lang, structure: "inline" })
    .replaceAll("<br>", "\n");
}
