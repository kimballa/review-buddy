export const MAX_TOOL_PAYLOAD_BYTES = 10_000;
const TRUNCATED = "\n… [truncated at 10 kB]";

/** Bounds the saved preview in UTF-8 bytes, including the truncation notice. */
export function limitToolPayload(text: string): string {
  if (text.length <= MAX_TOOL_PAYLOAD_BYTES && Buffer.byteLength(text) <= MAX_TOOL_PAYLOAD_BYTES) return text;
  const budget = MAX_TOOL_PAYLOAD_BYTES - Buffer.byteLength(TRUNCATED);
  const bytes = Buffer.from(text.slice(0, budget + 1));
  let end = budget;
  while ((bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString("utf8") + TRUNCATED;
}
