export const MAX_TOOL_PAYLOAD_BYTES = 10_000;
const TRUNCATED = "\n… [truncated at 10 kB]";
const MAX_PREVIEW_DEPTH = 16;
const MAX_PREVIEW_ENTRIES = 512;

/** Bounds the saved preview in UTF-8 bytes, including the truncation notice. */
export function limitToolPayload(text: string): string {
  if (text.length <= MAX_TOOL_PAYLOAD_BYTES && Buffer.byteLength(text) <= MAX_TOOL_PAYLOAD_BYTES) return text;
  const budget = MAX_TOOL_PAYLOAD_BYTES - Buffer.byteLength(TRUNCATED);
  const bytes = Buffer.from(text.slice(0, budget + 1));
  let end = budget;
  while ((bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString("utf8") + TRUNCATED;
}

function* previewEntries(value: object): Iterable<[string, unknown]> {
  if (Array.isArray(value)) {
    for (const element of value) yield ["", element];
  } else {
    for (const key in value) {
      if (Object.hasOwn(value, key)) yield [key, (value as Record<string, unknown>)[key]];
    }
  }
}

/** Renders a prefix of a parsed App Server object with bounded depth, breadth, and text. */
export function renderToolPreview(
  value: Record<string, unknown>,
  includeKey: (key: string, value: unknown) => boolean = () => true,
): string {
  const chunks: string[] = [];
  let remainingBytes = MAX_TOOL_PAYLOAD_BYTES;
  let remainingEntries = MAX_PREVIEW_ENTRIES;

  function append(text: string): boolean {
    chunks.push(text);
    remainingBytes -= Buffer.byteLength(text);
    return remainingBytes >= 0;
  }

  function appendString(text: string): boolean {
    // Escape at most the remaining budget's worth of code units, including when a single value is huge.
    return append(JSON.stringify(text.slice(0, remainingBytes)));
  }

  function write(value: unknown, depth: number): boolean {
    if (typeof value === "string") return appendString(value);
    if (value === null || typeof value !== "object") return append(JSON.stringify(value) ?? "null");
    if (depth >= MAX_PREVIEW_DEPTH) return appendString("… [nesting truncated]");

    const array = Array.isArray(value);
    if (!append(array ? "[" : "{")) return false;
    let separator = "\n";
    for (const [key, child] of previewEntries(value)) {
      if (remainingEntries-- === 0) return false;
      if (depth === 0 && !includeKey(key, child)) continue;
      if (!append(separator + "  ".repeat(depth + 1))) return false;
      if (!array && (!appendString(key) || !append(": "))) return false;
      if (!write(child, depth + 1)) return false;
      separator = ",\n";
    }
    if (separator === ",\n" && !append("\n" + "  ".repeat(depth))) return false;
    return append(array ? "]" : "}");
  }

  const complete = write(value, 0);
  const preview = chunks.join("");
  return limitToolPayload(complete ? preview : preview + "\n… [preview truncated]");
}
