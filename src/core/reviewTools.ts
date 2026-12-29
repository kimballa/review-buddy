import type { ToolSpec } from "./agents/agent";
import { reviewersFor } from "./config";
import { z } from "zod";
import { REPO_PATTERN } from "../shared/prInput";
import { MEMORY_NAME } from "./memories";
import { validateProposal } from "../shared/directives";
import { MAX_POLL_SECONDS, MIN_POLL_SECONDS } from "../shared/settings";
import type { ConfigProposal, Issue, Reviewer } from "../shared/types";
import { parseLocation, type CodeLocation } from "../shared/viewers";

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
function tool(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[],
): ToolSpec {
  return {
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
const reviewerQuery = z.strictObject({
  detail: z.enum(["names", "triggers", "instructions"]).optional(),
  repo: z.string().regex(REPO_PATTERN).optional(),
});
export const listReviewersTool = tool(
  "ListReviewers",
  "List applicable reviewers with scope. Detail is cumulative from names to triggers to full instructions. In standalone chat, omit repo for globals only or specify owner/repo.",
  { detail: { type: "string", enum: ["names", "triggers", "instructions"] }, repo: string },
  [],
);
export function reviewerList(value: unknown, agents: Reviewer[], currentRepo?: string): object[] {
  const { detail = "names", repo } = reviewerQuery.parse(value);
  if (currentRepo && repo && repo.toLowerCase() !== currentRepo.toLowerCase())
    throw new Error("Use this PR's repository.");
  const target = currentRepo ?? repo;
  const available = target ? reviewersFor(agents, target) : agents.filter((agent) => !agent.repo);
  return available.map(({ name, repo, trigger, instruction }) => ({
    name,
    scope: repo ? "repository" : "global",
    repo: repo || null,
    ...(detail !== "names" && { trigger }),
    ...(detail === "instructions" && { instruction }),
  }));
}

export const setupMcpTool = tool(
  "SetupMcp",
  "Request explicit permission to register ReviewBuddy MCP with access to saved reviews and PR tracking.",
  { client: { type: "string", enum: ["codex", "claude"] } },
  ["client"],
);
export const showTipTool = tool("ShowTip", "Display one eligible tip card in this conversation.", {}, []);
const repo = z.string().regex(REPO_PATTERN);
const checkout = z.strictObject({ repo, path: z.string().regex(/^\/[^\0\r\n]*$/) });
const reviewer = z.strictObject({
  repo,
  name: z.string().trim().min(1).max(80),
  trigger: z.string().trim().min(1),
  instruction: z.string().trim().min(1),
});
const memory = z.strictObject({
  scope: z.enum(["global", "repository"]),
  repo: repo.optional(),
  name: z.string().regex(MEMORY_NAME),
  text: z.string().trim().min(1).max(2000),
});
export const proposeConfigChangeTool = tool(
  "ProposeConfigChange",
  "Queue a suggestion for explicit approval in Proposals. Use owner/repo for default_repo, whole seconds (15 to 86400) for poll_interval_seconds, or the complete replacement list of paths for this PR's repository for personal_code_paths. For working_directory provide {repo,path} with an absolute path. For add_reviewer provide {repo,name,trigger,instruction}. For memory provide {scope,name,text}, plus repo for a repository memory in standalone chat. The name is a short lowercase slug, and an existing name is replaced.",
  {
    key: {
      type: "string",
      enum: [
        "default_repo",
        "poll_interval_seconds",
        "personal_code_paths",
        "working_directory",
        "add_reviewer",
        "memory",
      ],
    },
    value: {
      anyOf: [
        z.toJSONSchema(checkout),
        z.toJSONSchema(reviewer),
        z.toJSONSchema(memory),
        string,
        { type: "integer", minimum: MIN_POLL_SECONDS, maximum: MAX_POLL_SECONDS },
        { type: "array", items: string },
      ],
    },
    reason: string,
  },
  ["key", "value", "reason"],
);

export function configProposal(value: unknown): Pick<ConfigProposal, "key" | "value" | "reason"> {
  const args = argumentsFor(value, ["key", "value", "reason"]);
  if (args.key === "working_directory" || args.key === "add_reviewer") {
    const reason = z.string().trim().min(1).parse(args.reason);
    const value = (args.key === "working_directory" ? checkout : reviewer).parse(args.value);
    return { key: args.key, value, reason };
  }
  if (args.key === "memory") {
    const reason = z.string().trim().min(1).parse(args.reason);
    const { repo = "", ...value } = memory.parse(args.value);
    return { key: args.key, value: { ...value, repo }, reason };
  }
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

const viewerFields = { file: string, line: integer, endLine: integer };
export const viewerTools = [
  tool(
    "OpenDiff",
    "Show the user this PR's diff of one changed file in a tab beside the conversation. Use it when the user asks to see a change. Optional inclusive line and endLine scroll to and highlight those lines. They count on the head side, or on the base side with side old, which is for deleted lines.",
    { ...viewerFields, side: { type: "string", enum: ["new", "old"] } },
    ["file"],
  ),
  tool(
    "PreviewFile",
    "Show the user a whole file from the repository, with this PR applied, in a tab beside the conversation. Use it when the user asks to see a file. Optional inclusive line and endLine scroll to and highlight those lines.",
    viewerFields,
    ["file"],
  ),
];

export function viewerLocation(value: unknown): CodeLocation {
  const location = parseLocation(argumentsFor(value, ["file", "line", "endLine", "side"]));
  if (!location) throw new Error("Provide a repository-relative file and a valid line range.");
  return location;
}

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
): Omit<Issue, "id" | "source"> {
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
    resolution: status === "resolved" ? previous?.resolution : undefined,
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
  const inherited = { model: "", reasoning: "" };
  const oneOff: Reviewer = { name, repo, trigger: "", instruction, codex: inherited, claude: inherited };
  const selected = { ...(configured ?? oneOff), instruction };
  return { selected, detail: focus ? name + "\n\n" + focus : name };
}
