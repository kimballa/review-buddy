import { validateProposal, type ProposalDirective } from "../shared/directives";
import { MAX_POLL_SECONDS, MIN_POLL_SECONDS } from "../shared/settings";
import type { Issue, IssueFields, Reviewer } from "../shared/types";

const string = { type: "string" };
const integer = { type: "integer", minimum: 1 };
const fields = {
  body: string,
  file: string,
  line: integer,
  endLine: integer,
  priority: string,
  code: string,
};
function tool(name: string, description: string, properties: Record<string, unknown>, required: string[]) {
  return {
    type: "function",
    name,
    description,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
  };
}
export const issueTools = [
  tool("ListIssues", "Read this PR's local issues, including resolved issues.", {}, []),
  tool(
    "CreateIssue",
    "Record an open issue. Use a repo-relative file and inclusive head-side lines from the patch being reviewed. Omit line numbers for deleted lines or when the revision is uncertain. Only ReviewBuddy may credit a reporting specialist by source.",
    { ...fields, source: string },
    ["body"],
  ),
  tool(
    "EditIssue",
    "Update only supplied fields. Use null to clear optional fields.",
    {
      id: integer,
      status: { enum: ["open", "resolved"], type: "string" },
      ...Object.fromEntries(
        Object.entries(fields).map(([key, schema]) => [
          key,
          key === "body" ? schema : { ...schema, type: [schema.type, "null"] },
        ]),
      ),
    },
    ["id"],
  ),
];
export const proposeConfigChangeTool = tool(
  "ProposeConfigChange",
  "Queue a suggestion for explicit approval in Proposals. Use owner/repo for default_repo, whole seconds (15 to 86400) for poll_interval_seconds, or the complete replacement list of paths for this PR's repository for personal_code_paths.",
  {
    key: { type: "string", enum: ["default_repo", "poll_interval_seconds", "personal_code_paths"] },
    value: {
      anyOf: [
        string,
        { type: "integer", minimum: MIN_POLL_SECONDS, maximum: MAX_POLL_SECONDS },
        { type: "array", items: string },
      ],
    },
    reason: string,
  },
  ["key", "value", "reason"],
);

export function configProposal(value: unknown): ProposalDirective {
  const args = argumentsFor(value, ["key", "value", "reason"]);
  const proposal = validateProposal(args);
  if (!proposal || !proposal.reason.trim())
    throw new Error("Provide a supported setting, matching value and reason.");
  return proposal;
}

export const startReviewerTool = tool(
  "StartReviewer",
  "Run a user-requested review of the current PR. Use a configured name when available. Otherwise supply a short name and required review focus for a one-off specialist.",
  { name: string, focus: string },
  ["name"],
);

function argumentsFor(value: unknown, allowed: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !allowed.includes(k))
  )
    throw new Error("Invalid arguments.");
  return value as Record<string, unknown>;
}

export function issueFields(
  value: unknown,
  previous?: Issue,
  reviewedHeadSha?: string,
): IssueFields & Pick<Issue, "status" | "locationHeadSha"> {
  const args = argumentsFor(value, [...Object.keys(fields), ...(previous ? ["status"] : [])]);
  const merged: Record<string, unknown> = { ...previous, ...args };
  function text(key: string, limit: number): string | undefined {
    const v = merged[key];
    if (v == null) return undefined;
    if (typeof v !== "string" || v.length > limit) throw new Error("Invalid " + key);
    return v.trim() || undefined;
  }
  function number(key: string): number | undefined {
    const v = merged[key];
    if (v == null) return undefined;
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1) throw new Error("Invalid " + key);
    return v;
  }
  const body = text("body", 32000),
    file = text("file", 1024),
    line = number("line"),
    endLine = number("endLine");
  if (!body) throw new Error("Issue text is required.");
  if (file && (/^[/\\]|[\r\n]/.test(file) || file.split("/").includes("..")))
    throw new Error("Use a repository-relative path.");
  if ((line && !file) || (endLine && (!line || endLine < line)))
    throw new Error("Provide a file and a valid line range.");
  const sameLocation =
    previous && file === previous.file && line === previous.line && endLine === previous.endLine;
  const suppliedLocation =
    typeof args.file === "string" &&
    typeof args.line === "number" &&
    (endLine === undefined || Object.hasOwn(args, "endLine"));
  const locationHeadSha =
    file && line
      ? ((suppliedLocation ? reviewedHeadSha : undefined) ??
        (sameLocation ? previous?.locationHeadSha : undefined))
      : undefined;
  const status = previous ? merged.status : "open";
  if (status !== "open" && status !== "resolved") throw new Error("Invalid issue status.");
  return {
    body,
    file,
    line,
    endLine,
    priority: text("priority", 64),
    code: text("code", 64),
    status,
    locationHeadSha,
  };
}

export function requestedReviewer(
  value: unknown,
  available: Reviewer[],
  repo: string,
): { selected: Reviewer; detail: string } {
  const { name, focus } = argumentsFor(value, ["name", "focus"]);
  if (typeof name !== "string" || !name.trim() || name !== name.trim() || /[\r\n]/.test(name))
    throw new Error("Invalid reviewer name.");
  if (focus !== undefined && (typeof focus !== "string" || focus.length > 2000))
    throw new Error("Invalid review focus.");
  const configured = available.find((row) => row.name.toLowerCase() === name.toLowerCase());
  if (!configured && (!focus?.trim() || name.length > 80 || /^(User|ReviewBuddy)$/i.test(name)))
    throw new Error("Unknown reviewer. Provide a name and focus for a one-off review.");
  const instruction = [configured?.instruction, focus?.trim()].filter(Boolean).join("\n");
  const selected = { ...(configured ?? { name, repo, trigger: "", model: "", reasoning: "" }), instruction };
  return { selected, detail: focus ? name + "\n\n" + focus : name };
}
