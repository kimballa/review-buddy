// Lazily created shiki highlighter with dual (light/dark) cyberpunk-friendly themes.

import { createHighlighterCore } from "shiki/core";
import type { HighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

const LANG_ALIASES: Readonly<Record<string, string>> = {
  ts: "typescript",
  js: "javascript",
  py: "python",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  yml: "yaml",
  md: "markdown",
  patch: "diff",
};

let highlighter: Promise<HighlighterCore> | undefined;

function load(): Promise<HighlighterCore> {
  highlighter ??= createHighlighterCore({
    themes: [import("shiki/themes/laserwave.mjs"), import("shiki/themes/catppuccin-latte.mjs")],
    langs: [
      import("shiki/langs/diff.mjs"),
      import("shiki/langs/typescript.mjs"),
      import("shiki/langs/tsx.mjs"),
      import("shiki/langs/javascript.mjs"),
      import("shiki/langs/python.mjs"),
      import("shiki/langs/sql.mjs"),
      import("shiki/langs/bash.mjs"),
      import("shiki/langs/json.mjs"),
      import("shiki/langs/yaml.mjs"),
      import("shiki/langs/toml.mjs"),
      import("shiki/langs/css.mjs"),
      import("shiki/langs/html.mjs"),
      import("shiki/langs/markdown.mjs"),
    ],
    // The JavaScript regex engine avoids loading WebAssembly under the renderer's CSP.
    engine: createJavaScriptRegexEngine(),
  });
  return highlighter;
}

/**
 * Highlights code to HTML whose token colors switch with the active theme via CSS variables.
 *
 * @param code Source text.
 * @param lang Fence language; unknown languages render as plain text.
 * @returns Shiki HTML (a `<pre class="shiki">` element) with escaped content.
 */
export async function highlight(code: string, lang: string): Promise<string> {
  const instance: HighlighterCore = await load();
  const resolved: string = LANG_ALIASES[lang] ?? lang;
  const known: boolean = instance.getLoadedLanguages().includes(resolved);
  return instance.codeToHtml(code, {
    lang: known ? resolved : "text",
    themes: { dark: "laserwave", light: "catppuccin-latte" },
    defaultColor: false,
  });
}
