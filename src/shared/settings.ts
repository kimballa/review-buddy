import type { AgentPlatform, CursorPreference, SaveResult, ThemePreference } from "./types";

export const MIN_POLL_SECONDS = 15;
export const MAX_POLL_SECONDS = 24 * 60 * 60;
export const DEFAULT_PATCH_PREVIEW_BYTES = 120_000;
export const DEFAULT_PATCH_PREVIEW_LINES = 3_000;
export const DEFAULT_MAX_PATCH_API_CALLS = 100;
export const DEFAULT_DELETE_AFTER_DAYS = 30;

/** Zero means PRs are never deleted. */
export function isDeleteAfterDays(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function isPatchLimit(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function isPollInterval(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_POLL_SECONDS &&
    value <= MAX_POLL_SECONDS
  );
}

export type AgentSandboxMode = "read-only" | "workspace-write" | "danger-full-access";

export const SANDBOX_LABELS: Record<AgentSandboxMode, string> = {
  "read-only": "Read-only",
  "workspace-write": "Sandbox write",
  "danger-full-access": "Full access",
};

export interface SettingsFields {
  cursor: CursorPreference;
  theme: ThemePreference;
  prefersReducedMotion: boolean | null;
  defaultRepo: string;
  pollIntervalSeconds: number;
  /** Null or zero keeps Done and untracked PRs forever. */
  deleteAfterDays: number | null;
  patchPreviewBytes: number;
  patchPreviewLines: number;
  maxPatchApiCalls: number;
  maxToolCalls: number | null;
  patchTempDirectory: string;
  autoApprove: boolean;
  reviewerSoftLimit: number;
  reviewerHardLimit: number;
  reviewerLogin: string;
  /** Applies after a restart. */
  agentPlatform: AgentPlatform;
  codexPath: string;
  codexModel: string;
  codexReasoningEffort: string;
  claudePath: string;
  claudeModel: string;
  claudeReasoningEffort: string;
  sandboxMode: AgentSandboxMode;
  networkAccess: boolean;
  ghPath: string;
}

export interface RepositorySettings {
  personalCodePaths: string[];
  /** Local checkout the review agent can inspect. */
  workingDirectory: string;
}

export interface SettingsView extends SettingsFields {
  /** Platform that is running, which differs from the saved one until a restart. */
  runningPlatform: AgentPlatform | "unknown";
  defaultPatchTempDirectory: string;
  hasGithubToken: boolean;
  repositories: Record<string, RepositorySettings>;
  knownRepos: string[];
}

export interface SettingsChanges extends Partial<SettingsFields> {
  /** Omit to keep the current token. An empty string clears it. */
  githubToken?: string;
  /** Repository changes keyed by owner/repo. Null removes the checkout and personal paths. */
  repositories?: Record<string, RepositorySettings | null>;
}

export type SettingsResult =
  { ok: true; settings: SettingsView; revision: string } | Extract<SaveResult, { ok: false }>;
