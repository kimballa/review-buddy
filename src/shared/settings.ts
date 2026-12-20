import type { CursorPreference, SaveResult, ThemePreference } from "./types";

export type AgentSandboxMode = "read-only" | "workspace-write" | "danger-full-access";

export interface SettingsFields {
  cursor: CursorPreference;
  theme: ThemePreference;
  prefersReducedMotion: boolean | null;
  defaultRepo: string;
  pollIntervalSeconds: number;
  reviewerSoftLimit: number;
  reviewerHardLimit: number;
  reviewerLogin: string;
  model: string;
  reasoningEffort: string;
  sandboxMode: AgentSandboxMode;
  networkAccess: boolean;
  ghPath: string;
  codexPath: string;
}

export interface RepositorySettings {
  personalCodePaths: string[];
  /** Local checkout the review agent can inspect. */
  workingDirectory: string;
}

export interface SettingsView extends SettingsFields {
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
