// Picks the syntax-highlighting language of a file or code fence. Names are shiki grammar names.

const LANGUAGES: ReadonlyMap<string, string> = new Map(
  Object.entries({
    bash: "sh bash zsh shell shellscript",
    bat: "bat cmd",
    c: "c",
    clojure: "clj cljs cljc edn",
    cmake: "cmake",
    // A .h file may hold C or C++, and the C++ grammar highlights both.
    cpp: "h cc cpp cxx c++ hh hpp hxx h++ ipp inl ino",
    csharp: "cs csx",
    css: "css",
    dart: "dart",
    diff: "diff patch",
    docker: "dockerfile",
    elixir: "ex exs",
    erlang: "erl hrl",
    fsharp: "fs fsi fsx",
    go: "go",
    graphql: "graphql gql",
    groovy: "groovy gradle",
    haskell: "hs",
    html: "html htm",
    ini: "ini cfg",
    java: "java",
    javascript: "js mjs cjs",
    json: "json",
    jsonc: "jsonc json5",
    jsx: "jsx",
    julia: "jl",
    kotlin: "kt kts",
    less: "less",
    lua: "lua",
    make: "makefile gnumakefile mk",
    markdown: "md markdown",
    nix: "nix",
    "objective-c": "m",
    "objective-cpp": "mm",
    ocaml: "ml mli",
    perl: "pl pm",
    php: "php",
    powershell: "ps1 psm1 psd1",
    proto: "proto",
    python: "py pyi pyw",
    r: "r",
    ruby: "rb rake gemspec gemfile rakefile",
    rust: "rs",
    scala: "scala sc sbt",
    scss: "scss",
    sql: "sql",
    svelte: "svelte",
    swift: "swift",
    terraform: "tf tfvars hcl",
    toml: "toml",
    tsx: "tsx",
    typescript: "ts mts cts",
    vue: "vue",
    xml: "xml xsd xsl svg plist",
    yaml: "yaml yml",
    zig: "zig",
  }).flatMap(([language, names]) => names.split(" ").map((name): [string, string] => [name, language])),
);

/** Resolves a code fence's language, such as `ts`; names it does not know pass through. */
export function fenceLanguage(name: string): string {
  return LANGUAGES.get(name) ?? name;
}

/** Finds a file's language from its extension or, for files such as `Makefile`, its name. */
export function languageForPath(path: string): string | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (name === "cmakelists.txt") return "cmake";
  if (name.startsWith("dockerfile.")) return "docker";
  return LANGUAGES.get(name.slice(name.lastIndexOf(".") + 1));
}
