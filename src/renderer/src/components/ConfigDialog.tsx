import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactElement, ReactNode } from "react";
import { MAX_POLL_SECONDS, MIN_POLL_SECONDS, SANDBOX_LABELS } from "../../../shared/settings";
import { REPO_PATTERN } from "../../../shared/prInput";
import { PLATFORM_NAMES } from "../../../shared/types";
import type { AgentPlatform } from "../../../shared/types";
import type {
  AgentSandboxMode,
  RepositorySettings,
  SettingsChanges,
  SettingsFields,
  SettingsResult,
  SettingsView,
} from "../../../shared/settings";
import { ChevronRightIcon } from "./icons/ChevronRightIcon";
import { EditFileIcon } from "./icons/EditFileIcon";
import { TrashIcon } from "./icons/TrashIcon";
import { Toast } from "./Toast";
import type { ToastNotice } from "./Toast";

const SANDBOX_HELP: Record<AgentSandboxMode, string> = {
  "read-only": "Read-only filesystem access, no network access.",
  "workspace-write": "Read the PR checkout and write in the ReviewBuddy runtime.",
  "danger-full-access": "Unrestricted access to the internet and any file on your computer.",
};

function Section({
  name,
  children,
  open,
  independent,
}: {
  name: string;
  children: ReactNode;
  open?: boolean;
  independent?: boolean;
}): ReactElement {
  return (
    <details name={independent ? undefined : "config-section"} open={open}>
      <summary>
        <ChevronRightIcon className="config-chevron" />
        {name}
      </summary>
      <div className="config-fields">{children}</div>
    </details>
  );
}

type FieldId = keyof SettingsFields | "githubToken" | `repo:${string}`;

/** The part of the pending edits that one field owns, if it has any. */
function pendingEdit(changes: SettingsChanges, field: FieldId): SettingsChanges | undefined {
  if (field.startsWith("repo:")) {
    const repo = field.slice("repo:".length);
    const value = changes.repositories?.[repo];
    return value === undefined ? undefined : { repositories: { [repo]: value } };
  }
  const key = field as keyof SettingsChanges;
  return changes[key] === undefined ? undefined : { [key]: changes[key] };
}

/** Drops an edit, unless the field has changed again since it was taken. */
function withoutEdit(changes: SettingsChanges, field: FieldId, edit: SettingsChanges): SettingsChanges {
  const next = { ...changes };
  if (field.startsWith("repo:")) {
    const repo = field.slice("repo:".length);
    if (next.repositories?.[repo] !== edit.repositories?.[repo]) return changes;
    const others = { ...next.repositories };
    delete others[repo];
    if (Object.keys(others).length) next.repositories = others;
    else delete next.repositories;
  } else {
    const key = field as keyof SettingsChanges;
    if (next[key] !== edit[key]) return changes;
    delete next[key];
  }
  return next;
}

/** A rejected path or name stays on screen to be corrected. Anything else returns to the saved value. */
function keepsRejectedText(field: FieldId, edit: SettingsChanges): boolean {
  if (field === "defaultRepo" || field === "patchTempDirectory") return true;
  return field.startsWith("repo:") && !!edit.repositories?.[field.slice("repo:".length)];
}

/** Says which platform's threads remain, since the user may have removed its CLI. */
function waitingThreads(left: Partial<Record<AgentPlatform, number>>): string {
  const total = Object.values(left).reduce((sum, count) => sum + count, 0);
  const counts = (Object.keys(left) as AgentPlatform[]).map(
    (platform) => `${left[platform]} ${PLATFORM_NAMES[platform]}`,
  );
  return `${counts.join(" and ")} thread${total === 1 ? "" : "s"} could not be deleted yet.`;
}

function RetentionField({
  value,
  onChange,
  onBlur,
  flush,
}: {
  value: number | null;
  onChange: (value: number | null) => void;
  onBlur: (input: HTMLInputElement) => void;
  flush: () => Promise<boolean>;
}): ReactElement {
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState<ToastNotice>();
  const dismiss = useCallback(() => setNotice(undefined), []);

  async function check(): Promise<void> {
    setChecking(true);
    setNotice(undefined);
    try {
      // The field that just lost focus may still be saving.
      await flush();
      const result = await window.reviewBuddy.deleteOldConversations();
      if (!result.ok) setNotice({ kind: "error", message: result.error });
      else if (!result.prs && !result.chats && !result.threadsLeft) {
        setNotice({ kind: "info", message: "Nothing to delete." });
      } else {
        const counts = [
          result.prs && `${result.prs} PR${result.prs === 1 ? "" : "s"}`,
          result.chats && `${result.chats} conversation${result.chats === 1 ? "" : "s"}`,
        ].filter(Boolean);
        const deleted = counts.length ? `Deleted ${counts.join(" and ")}. ` : "";
        setNotice(
          result.threadsLeft
            ? { kind: "error", message: deleted + waitingThreads(result.threadsLeft) }
            : { kind: "success", message: deleted.trim() },
        );
      }
    } catch {
      setNotice({ kind: "error", message: "Could not check for old conversations." });
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="config-wide config-retention">
      <label>
        Delete finished work after (days)
        <input
          type="number"
          min={0}
          step={1}
          placeholder="Never"
          aria-describedby="config-delete-help"
          value={value ?? ""}
          onChange={(event) => {
            onChange(event.target.value === "" ? null : event.target.valueAsNumber);
          }}
          onBlur={(event) => onBlur(event.target)}
        />
      </label>
      <button
        type="button"
        className="btn"
        disabled={checking || !(Number.isSafeInteger(value) && Number(value) > 0)}
        onClick={() => void check()}
      >
        Check now
      </button>
      <small id="config-delete-help">
        Permanently deletes Done and untracked PRs and archived conversations.
        <br />0 or empty for unlimited.
      </small>
      {notice && <Toast notice={notice} onDone={dismiss} />}
    </div>
  );
}

function ConfigFields({
  settings,
  autoApprove,
  changes,
  setChanges,
  commit,
  flush,
  focusRepo,
}: {
  settings: SettingsView;
  autoApprove: boolean;
  changes: SettingsChanges;
  setChanges: (changes: SettingsChanges) => void;
  /** Saves a field's pending edit. Pass the input so unreadable numbers are rejected. */
  commit: (field: FieldId, input?: HTMLInputElement) => void;
  flush: () => Promise<boolean>;
  focusRepo?: string;
}): ReactElement {
  const repoInputRef = useRef<HTMLInputElement>(null);
  const [newRepo, setNewRepo] = useState(focusRepo && !settings.repositories[focusRepo] ? focusRepo : "");
  const [repoError, setRepoError] = useState("");
  const current = { ...settings, autoApprove, ...changes };
  const repositories = { ...settings.repositories, ...changes.repositories };
  const knownRepos = [...new Set([...settings.knownRepos, ...Object.keys(settings.repositories)])];
  const repoInput = newRepo.trim().toLowerCase();

  function change<Key extends keyof SettingsFields>(key: Key, value: SettingsFields[Key]): void {
    const next = { ...changes };
    if (value === settings[key] && (key !== "autoApprove" || value === autoApprove)) delete next[key];
    else next[key] = value;
    setChanges(next);
  }

  /** For controls whose every change is a finished choice. */
  function choose<Key extends keyof SettingsFields>(key: Key, value: SettingsFields[Key]): void {
    change(key, value);
    commit(key);
  }

  function textInput(
    key:
      | "defaultRepo"
      | "reviewerLogin"
      | "codexPath"
      | "codexModel"
      | "codexReasoningEffort"
      | "claudePath"
      | "claudeModel"
      | "claudeReasoningEffort"
      | "ghPath"
      | "patchTempDirectory",
    label: string,
    placeholder: string,
    { list, wide }: { list?: string; wide?: boolean } = {},
  ): ReactElement {
    return (
      <label className={wide ? "config-wide" : undefined}>
        {label}
        <input
          value={current[key]}
          onChange={(event) => change(key, event.target.value)}
          onBlur={() => commit(key)}
          placeholder={placeholder}
          list={list}
        />
      </label>
    );
  }

  function changeRepo(repo: string, settingsForRepo: RepositorySettings | null): void {
    const edits = { ...changes.repositories };
    if (JSON.stringify(settingsForRepo) === JSON.stringify(settings.repositories[repo] ?? null))
      delete edits[repo];
    else edits[repo] = settingsForRepo;
    const next = { ...changes };
    if (Object.keys(edits).length) next.repositories = edits;
    else delete next.repositories;
    setChanges(next);
  }

  function addRepo(): void {
    if (!REPO_PATTERN.test(repoInput)) {
      setRepoError("Enter a repository as owner/repo.");
      return;
    }
    if (repositories[repoInput]) {
      setRepoError("That repository is already listed.");
      return;
    }
    changeRepo(repoInput, { personalCodePaths: [], workingDirectory: "" });
    commit(`repo:${repoInput}`);
    setNewRepo("");
    setRepoError("");
  }

  return (
    <>
      <datalist id="config-known-repos">
        {knownRepos.map((repo) => (
          <option key={repo} value={repo} />
        ))}
      </datalist>
      <Section name="UI" open={!focusRepo}>
        <label>
          Cursor
          <select
            value={current.cursor}
            onChange={(event) => choose("cursor", event.target.value as SettingsFields["cursor"])}
          >
            <option value="bar">Bar</option>
            <option value="block">Block</option>
            <option value="underscore">Underscore</option>
          </select>
        </label>
        <label>
          Theme
          <select
            value={current.theme}
            onChange={(event) => choose("theme", event.target.value as SettingsFields["theme"])}
          >
            <option value="system">Follow system</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
        <label>
          Reduced motion
          <select
            value={String(current.prefersReducedMotion)}
            onChange={(event) =>
              choose(
                "prefersReducedMotion",
                event.target.value === "null" ? null : event.target.value === "true",
              )
            }
          >
            <option value="null">Follow system</option>
            <option value="true">Reduce motion</option>
            <option value="false">Allow motion</option>
          </select>
        </label>
        <RetentionField
          value={current.deleteAfterDays}
          onChange={(value) => change("deleteAfterDays", value)}
          onBlur={(input) => commit("deleteAfterDays", input)}
          flush={flush}
        />
      </Section>
      <Section name="GitHub">
        {textInput("defaultRepo", "Default repository", "owner/repo", { list: "config-known-repos" })}
        <label>
          Poll interval (seconds)
          <input
            type="number"
            min={MIN_POLL_SECONDS}
            max={MAX_POLL_SECONDS}
            step={1}
            value={Number.isNaN(current.pollIntervalSeconds) ? "" : current.pollIntervalSeconds}
            onChange={(event) => change("pollIntervalSeconds", event.target.valueAsNumber)}
            onBlur={(event) => commit("pollIntervalSeconds", event.target)}
          />
        </label>
        {textInput("reviewerLogin", "Reviewer login", "Use signed-in GitHub account", { wide: true })}
        <div className="config-wide config-token">
          <label>
            GitHub token
            <input
              type="password"
              autoComplete="off"
              aria-describedby="config-token-help"
              placeholder={settings.hasGithubToken ? "Token saved" : "Optional"}
              value={changes.githubToken ?? ""}
              onChange={(event) => {
                const next = { ...changes };
                if (event.target.value) next.githubToken = event.target.value;
                else delete next.githubToken;
                setChanges(next);
              }}
              onBlur={() => commit("githubToken")}
            />
          </label>
          {settings.hasGithubToken && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setChanges({ ...changes, githubToken: "" });
                commit("githubToken");
              }}
            >
              Remove token
            </button>
          )}
          <small id="config-token-help">Used by the agent after restart.</small>
        </div>
      </Section>
      <Section name="Agent">
        <label>
          Platform
          <select
            value={current.agentPlatform}
            aria-describedby="config-platform-help"
            onChange={(event) => choose("agentPlatform", event.target.value as AgentPlatform)}
          >
            {(["codex", "claude", "fake"] as const)
              .filter((platform) => platform !== "fake" || settings.agentPlatform === "fake")
              .map((platform) => (
                <option key={platform} value={platform}>
                  {PLATFORM_NAMES[platform]}
                </option>
              ))}
          </select>
        </label>
        <small id="config-platform-help" className="config-wide" role="status">
          {settings.runningPlatform === settings.agentPlatform
            ? "A new platform applies after restart."
            : `${settings.runningPlatform === "unknown" ? "No agent" : PLATFORM_NAMES[settings.runningPlatform]} is running. Restart ReviewBuddy to switch to ${PLATFORM_NAMES[settings.agentPlatform]}.`}
        </small>
        <label className="config-check config-wide">
          <input
            type="checkbox"
            checked={current.autoApprove}
            onChange={(event) => choose("autoApprove", event.target.checked)}
          />
          Auto mode
        </label>
        {!autoApprove && settings.autoApprove && changes.autoApprove === undefined && (
          <div className="config-wide">
            <button type="button" className="btn" onClick={() => choose("autoApprove", false)}>
              Keep Auto off after restart
            </button>
          </div>
        )}
        {(["reviewerSoftLimit", "reviewerHardLimit"] as const).map((key) => (
          <label key={key}>
            {key === "reviewerSoftLimit" ? "Reviewers before approval" : "Maximum reviewers per turn"}
            <input
              type="number"
              min={0}
              step={1}
              value={Number.isNaN(current[key]) ? "" : current[key]}
              onChange={(event) => change(key, event.target.valueAsNumber)}
              onBlur={(event) => commit(key, event.target)}
            />
          </label>
        ))}
        {(
          [
            ["patchPreviewBytes", "Max patch preview bytes"],
            ["patchPreviewLines", "Max patch preview lines"],
            ["maxPatchApiCalls", "Max patch API calls"],
          ] as const
        ).map(([key, label]) => (
          <label key={key}>
            {label}
            <input
              type="number"
              min={1}
              step={1}
              value={Number.isNaN(current[key]) ? "" : current[key]}
              onChange={(event) => change(key, event.target.valueAsNumber)}
              onBlur={(event) => commit(key, event.target)}
            />
          </label>
        ))}
        {textInput("patchTempDirectory", "Patch temp directory", settings.defaultPatchTempDirectory)}
        <label>
          Max tool calls per turn
          <input
            type="number"
            min={0}
            step={1}
            placeholder="Unlimited"
            value={current.maxToolCalls ?? ""}
            onChange={(event) =>
              change("maxToolCalls", event.target.value === "" ? null : event.target.valueAsNumber)
            }
            onBlur={(event) => commit("maxToolCalls", event.target)}
          />
        </label>
        <label>
          Sandbox mode
          <select
            className="sandbox-select"
            value={current.sandboxMode}
            aria-describedby="config-sandbox-help"
            onChange={(event) => choose("sandboxMode", event.target.value as AgentSandboxMode)}
          >
            {Object.entries(SANDBOX_LABELS).map(([mode, label]) => (
              <option key={mode} value={mode}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {current.sandboxMode === "workspace-write" && (
          <label className="config-check sandbox-network">
            <input
              type="checkbox"
              checked={current.networkAccess}
              onChange={(event) => choose("networkAccess", event.target.checked)}
            />
            Allow shell network access
          </label>
        )}
        <small id="config-sandbox-help" className="config-wide sandbox-help">
          {SANDBOX_HELP[current.sandboxMode]}
        </small>
        <small className="config-wide">Sandbox settings apply on the next agent turn.</small>
      </Section>
      <Section name="Codex">
        {textInput("codexPath", "Codex path", "Find codex on PATH", { wide: true })}
        {textInput("codexModel", "Model", "Codex default")}
        {textInput("codexReasoningEffort", "Reasoning level", "Codex default", {
          list: "config-codex-reasoning-levels",
        })}
        <datalist id="config-codex-reasoning-levels">
          {["minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"].map((level) => (
            <option key={level} value={level} />
          ))}
        </datalist>
        <small className="config-wide">
          Model and reasoning apply on the next agent turn. The path applies after restart.
        </small>
      </Section>
      <Section name="Claude">
        {textInput("claudePath", "Claude path", "Find claude on PATH", { wide: true })}
        {textInput("claudeModel", "Model", "Claude default")}
        {textInput("claudeReasoningEffort", "Reasoning level", "Claude default", {
          list: "config-claude-reasoning-levels",
        })}
        <datalist id="config-claude-reasoning-levels">
          {["low", "medium", "high", "xhigh", "max"].map((level) => (
            <option key={level} value={level} />
          ))}
        </datalist>
        <small className="config-wide">
          Model and reasoning apply on the next agent turn. The path applies after restart.
        </small>
      </Section>
      <Section name="Tools">
        {textInput("ghPath", "gh path", "Find gh on PATH", { wide: true })}
        <small className="config-wide">The gh path applies after restart.</small>
      </Section>
      <Section name="Repositories" open={!!focusRepo}>
        <div className="config-wide config-repos">
          {Object.entries(repositories).map(
            ([repo, repoSettings]) =>
              repoSettings && (
                <Section name={repo} key={repo} open independent>
                  <label>
                    Working directory
                    <input
                      autoFocus={repo === focusRepo}
                      placeholder="Path to a local checkout"
                      value={repoSettings.workingDirectory}
                      onChange={(event) =>
                        changeRepo(repo, { ...repoSettings, workingDirectory: event.target.value })
                      }
                      onBlur={() => commit(`repo:${repo}`)}
                    />
                  </label>
                  <label>
                    Personal code paths
                    <textarea
                      rows={3}
                      placeholder="One path per line"
                      value={repoSettings.personalCodePaths.join("\n")}
                      onChange={(event) =>
                        changeRepo(repo, {
                          ...repoSettings,
                          personalCodePaths: event.target.value.split("\n"),
                        })
                      }
                      onBlur={() => commit(`repo:${repo}`)}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      repoInputRef.current?.focus();
                      changeRepo(repo, null);
                      commit(`repo:${repo}`);
                    }}
                  >
                    <TrashIcon />
                    Remove {repo}
                  </button>
                </Section>
              ),
          )}
          <div className="config-add-repo">
            <label>
              Add a new repo
              <input
                ref={repoInputRef}
                autoFocus={!!focusRepo && !repositories[focusRepo]}
                placeholder="owner/repo"
                list="config-known-repos"
                value={newRepo}
                onChange={(event) => {
                  setNewRepo(event.target.value);
                  setRepoError("");
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    addRepo();
                  }
                }}
              />
            </label>
            <button type="button" className="btn" onClick={addRepo} disabled={!repoInput}>
              Add repo
            </button>
          </div>
          {repoError && (
            <div className="error" role="alert">
              {repoError}
            </div>
          )}
        </div>
      </Section>
    </>
  );
}

export function ConfigDialog({
  autoApprove,
  focusRepo,
  onClose,
  onSaved,
}: {
  autoApprove: boolean;
  /** Lowercased owner/repo to open the Repositories section at, ready to add or edit. */
  focusRepo?: string;
  onClose: () => void;
  onSaved: (changes: SettingsChanges) => void;
}): ReactElement {
  const dialog = useRef<HTMLDialogElement>(null);
  const [result, setResult] = useState<SettingsResult>();
  const [changes, setChangesState] = useState<SettingsChanges>({});
  const [error, setError] = useState("");
  // Events can save an edit before React has rendered it, so these are read through refs.
  const latest = useRef<SettingsResult>(undefined);
  const pending = useRef<SettingsChanges>({});
  const queue = useRef(Promise.resolve(true));
  const saving = useRef(0);

  function setChanges(next: SettingsChanges): void {
    pending.current = next;
    setChangesState(next);
  }

  /** Each save needs the revision from a fresh read. */
  const load = useCallback(
    (): Promise<void> =>
      window.reviewBuddy
        .getSettings()
        .catch((): SettingsResult => ({ ok: false, error: "Could not load settings." }))
        .then((next) => {
          latest.current = next;
          setResult(next);
        }),
    [],
  );

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    void load();
    return () => element?.close();
  }, [load]);

  async function save(field: FieldId, edit: SettingsChanges): Promise<boolean> {
    // An earlier save of the same edit, from Enter and then blur, has already handled it.
    if (withoutEdit(pending.current, field, edit) === pending.current) return true;
    const current = latest.current;
    if (!current?.ok) return false;
    let problem = "";
    try {
      const saved = await window.reviewBuddy.saveSettings(current.revision, edit);
      if (!saved.ok) problem = saved.error;
    } catch {
      problem = "Could not save settings.";
    }
    await load();
    if (!problem || !keepsRejectedText(field, edit)) {
      setChanges(withoutEdit(pending.current, field, edit));
    }
    setError(problem);
    if (!problem) onSaved(edit);
    return !problem;
  }

  function commit(field: FieldId, input?: HTMLInputElement): void {
    const edit = pendingEdit(pending.current, field);
    // A number input reports unreadable text as empty, which some settings read as "unlimited".
    if (input?.validity.badInput) {
      if (edit) setChanges(withoutEdit(pending.current, field, edit));
      const current = latest.current;
      input.value = "";
      input.value = String((current?.ok && current.settings[field as keyof SettingsFields]) ?? "");
      setError("Enter a number.");
      return;
    }
    if (!edit) return;
    saving.current += 1;
    queue.current = queue.current
      .then(() => save(field, edit))
      .finally(() => {
        saving.current -= 1;
      });
  }

  async function close(): Promise<void> {
    // Escape leaves the focused field without blurring it.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const wasSaving = saving.current > 0;
    const saved = await queue.current;
    // Stay open to show why the last edit was rejected.
    if (wasSaving && !saved) return;
    onClose();
  }

  function commitOnEnter(event: KeyboardEvent): void {
    const { target } = event;
    if (event.key !== "Enter" || event.defaultPrevented || !(target instanceof HTMLInputElement)) return;
    event.preventDefault();
    target.blur();
    target.focus();
  }

  return (
    <dialog
      ref={dialog}
      className="dialog config-dialog"
      aria-labelledby="config-title"
      onCancel={(event) => {
        event.preventDefault();
        void close();
      }}
    >
      <form onSubmit={(event) => event.preventDefault()} onKeyDown={commitOnEnter} noValidate>
        <h2 id="config-title">Edit config</h2>
        <div className="config-sections">
          {result?.ok && (
            <ConfigFields
              settings={result.settings}
              autoApprove={autoApprove}
              changes={changes}
              setChanges={setChanges}
              commit={commit}
              flush={() => queue.current}
              focusRepo={focusRepo}
            />
          )}
          {!result && <p>Loading settings…</p>}
          {result?.ok === false && (
            <div className="error" role="alert">
              {result.error}
            </div>
          )}
        </div>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="buttons">
          <button
            type="button"
            className="btn config-edit-file"
            onClick={() =>
              void window.reviewBuddy
                .openConfigFile()
                .then(setError, () => setError("Could not open the config file."))
            }
          >
            <EditFileIcon />
            Edit file
          </button>
          <button type="button" className="btn primary" onClick={() => void close()}>
            Close
          </button>
        </div>
      </form>
    </dialog>
  );
}
