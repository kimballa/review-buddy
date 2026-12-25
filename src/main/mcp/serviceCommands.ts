// What the CLI and MCP server ask the running app or daemon to do, since it owns all writes.

import { z } from "zod";
import { SECTION_TITLES } from "../../shared/types";
import { parsePrInput, prKey } from "../../shared/prInput";
import type { ReviewService } from "../reviewService";

const pr = z.string().max(2048);
export const commandSchema = z.discriminatedUnion("type", [
  /** `pr` is a PR key, or the URL of a pull request or stack. */
  z.strictObject({ type: z.literal("pr-add"), pr }),
  z.strictObject({ type: z.literal("pr-drop"), pr }),
  z.strictObject({ type: z.literal("pr-close"), pr }),
  /** Changes nothing: asks whether a turn is under way, which is not in the database. */
  z.strictObject({ type: z.literal("pr-activity"), pr }),
  z.strictObject({ type: z.literal("issue-add"), pr, body: z.string().trim().min(1).max(32_000) }),
  z.strictObject({ type: z.literal("issue-close"), id: z.int().positive() }),
]);
export type ServiceCommand = z.infer<typeof commandSchema>;

const commandDataSchema = z.object({
  /** False when there was nothing to do, such as closing an issue that is already closed. */
  changed: z.boolean(),
  /** The PR's key; absent when a stack was added. */
  pr: z.string().optional(),
  /** The issue's number, for the issue commands. */
  issue: z.number().optional(),
  /** Keys of the PRs a stack added; PRs already tracked are left out. */
  prs: z.array(z.string()).optional(),
  /** For `pr-activity`: whether a turn is running or queued. */
  working: z.boolean().optional(),
});

export const commandResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), message: z.string(), data: commandDataSchema }),
  z.object({
    ok: z.literal(false),
    error: z.string(),
    /** Keys of the PRs a stack added before others failed. */
    prs: z.array(z.string()).optional(),
  }),
]);
/** What to tell the user, and the same as data for scripts. */
export type CommandResult = z.infer<typeof commandResultSchema>;

async function addPr(service: ReviewService, input: string): Promise<CommandResult> {
  const parsed = parsePrInput(input, "");
  if (!parsed.ok) return parsed;
  const result = parsed.stack ? await service.addPr(input) : await service.trackPr(parsed.ref);
  if (!result.ok) return { ok: false, error: result.error, prs: result.added };
  if (parsed.stack) {
    const prs = result.added ?? [];
    return {
      ok: true,
      message: prs.length ? prs.join("\n") : "Every pull request in the stack is already tracked.",
      data: { changed: prs.length > 0, prs },
    };
  }
  return {
    ok: true,
    data: { changed: !result.alreadyTracked, pr: result.key },
    message: result.alreadyTracked
      ? `${result.key} is already tracked.`
      : `Added ${result.key}. ReviewBuddy is taking a first look.`,
  };
}

/** Carries out one command. */
export async function runServiceCommand(
  service: ReviewService,
  command: ServiceCommand,
): Promise<CommandResult> {
  if (command.type === "pr-add") return addPr(service, command.pr);
  if (command.type === "issue-close") {
    const result = service.closeIssue(command.id);
    if (!result.ok) return result;
    const state = result.alreadyClosed ? "is already closed" : "closed";
    return {
      ok: true,
      message: `Issue #${command.id} on ${result.key} ${state}.`,
      data: { changed: !result.alreadyClosed, pr: result.key, issue: command.id },
    };
  }

  const parsed = parsePrInput(command.pr, "");
  if (!parsed.ok) return parsed;
  const tracked = service.findTracked(prKey(parsed.ref));
  if (!tracked) return { ok: false, error: `${prKey(parsed.ref)} is not tracked in ReviewBuddy.` };
  const { key } = tracked;
  switch (command.type) {
    case "pr-activity": {
      const working = service.isWorking(key);
      return {
        ok: true,
        message: working ? "Working." : "Idle.",
        data: { changed: false, pr: key, working },
      };
    }
    case "pr-drop":
      service.stopTracking(key);
      return { ok: true, message: `Stopped tracking ${key}.`, data: { changed: true, pr: key } };
    case "pr-close":
      if (tracked.section === "done")
        return {
          ok: true,
          message: `${key} is already in ${SECTION_TITLES.done}.`,
          data: { changed: false, pr: key },
        };
      service.movePr(key, "done", 0);
      return {
        ok: true,
        message: `Moved ${key} to ${SECTION_TITLES.done}.`,
        data: { changed: true, pr: key },
      };
    case "issue-add": {
      const known = new Set(service.issues(key).map(({ id }) => id));
      const saved = service.saveIssue(key, { body: command.body });
      if (!saved.ok) return saved;
      const added = service.issues(key).find(({ id }) => !known.has(id));
      return {
        ok: true,
        message: `Added issue #${added?.id} to ${key}.`,
        data: { changed: true, pr: key, issue: added?.id },
      };
    }
  }
}
