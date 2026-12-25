// Changes the CLI asks the running app or daemon to make, which owns all writes.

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
  z.strictObject({ type: z.literal("issue-add"), pr, body: z.string().trim().min(1).max(32_000) }),
  z.strictObject({ type: z.literal("issue-close"), id: z.int().positive() }),
]);
export type ServiceCommand = z.infer<typeof commandSchema>;

export const commandResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), message: z.string() }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);
/** What to tell the user. */
export type CommandResult = z.infer<typeof commandResultSchema>;

async function addPr(service: ReviewService, input: string): Promise<CommandResult> {
  const parsed = parsePrInput(input, "");
  if (!parsed.ok) return parsed;
  const result = parsed.stack ? await service.addPr(input) : await service.trackPr(parsed.ref);
  if (!result.ok) return result;
  if (parsed.stack)
    return { ok: true, message: `Added ${result.added ?? 0} new pull request(s) from the stack.` };
  return {
    ok: true,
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
    return { ok: true, message: `Issue #${command.id} on ${result.key} ${state}.` };
  }

  const parsed = parsePrInput(command.pr, "");
  if (!parsed.ok) return parsed;
  const tracked = service.findTracked(prKey(parsed.ref));
  if (!tracked) return { ok: false, error: `${prKey(parsed.ref)} is not tracked in ReviewBuddy.` };
  const { key } = tracked;
  switch (command.type) {
    case "pr-drop":
      service.stopTracking(key);
      return { ok: true, message: `Stopped tracking ${key}.` };
    case "pr-close":
      if (tracked.section === "done")
        return { ok: true, message: `${key} is already in ${SECTION_TITLES.done}.` };
      service.movePr(key, "done", 0);
      return { ok: true, message: `Moved ${key} to ${SECTION_TITLES.done}.` };
    case "issue-add": {
      const known = new Set(service.issues(key).map(({ id }) => id));
      const saved = service.saveIssue(key, { body: command.body });
      if (!saved.ok) return saved;
      const added = service.issues(key).find(({ id }) => !known.has(id));
      return { ok: true, message: `Added issue #${added?.id} to ${key}.` };
    }
  }
}
