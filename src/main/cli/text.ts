// Plain-text formatting for the terminal.

/** Issue and PR text comes from other people and agents; keep it from driving the terminal. */
export function printable(text: string): string {
  const plain = text.replace(/\r\n?/g, "\n").replace(/\t/g, "  ");
  // Every control character but the newline.
  // eslint-disable-next-line no-control-regex
  return plain.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");
}

/** `printable` text on a single line. */
export function oneLine(text: string): string {
  return printable(text).replace(/\n/g, " ").trim();
}

/** Wraps one line at spaces, indenting continuations like the line itself (or its list marker). */
function wrap(line: string, width: number): string[] {
  if (!line.trim()) return [""];
  // Past half the width, an indent would leave no room for text.
  const limit = Math.floor(width / 2);
  const indent = line.length - line.trimStart().length;
  let rest = " ".repeat(Math.min(indent, limit)) + line.trim();
  const hang = " ".repeat(Math.min(rest.match(/^\s*(?:[-*+] |\d+[.)] )?/)![0].length, limit));
  const lines: string[] = [];
  while (rest.length > width) {
    const space = rest.lastIndexOf(" ", width);
    // A word longer than the line, such as a URL, stays whole.
    const end = space > hang.length ? space : rest.indexOf(" ", width);
    if (end < 0) break;
    lines.push(rest.slice(0, end).trimEnd());
    rest = hang + rest.slice(end).trimStart();
  }
  lines.push(rest);
  return lines;
}

/** Wraps Markdown for reading, leaving fenced code as written. */
export function wrapBody(body: string, width: number): string[] {
  let fenced = false;
  return printable(body)
    .trim()
    .split("\n")
    .flatMap((line) => {
      const fence = /^\s*(```|~~~)/.test(line);
      if (fence) fenced = !fenced;
      return fence || fenced ? [line] : wrap(line, width);
    });
}

/** `1 issue`, `2 issues`. */
export function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}
