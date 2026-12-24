import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, ReactElement, ReactNode } from "react";
import { MAX_POLL_SECONDS, MIN_POLL_SECONDS, SANDBOX_LABELS } from "../../../shared/settings";
import { REPO_PATTERN } from "../../../shared/prInput";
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

function RetentionField({
  value,
  saved,
  onChange,
}: {
  value: number | null;
  saved: number | null;
  onChange: (value: number | null) => void;
}): ReactElement {
  const [checking, setChecking] = useState(false);
  const [status, setStatus] = useState("");
  const unsaved = value !== saved;
  const dismiss = useCallback(() => setStatus(""), []);

  async function check(): Promise<void> {
    setChecking(true);
    setStatus("");
    try {
      const result = await window.reviewBuddy.deleteOldPrs();
      if (!result.ok) setStatus(result.error);
      else if (!result.deleted) setStatus("Nothing to delete.");
      else setStatus(`Deleted ${result.deleted} PR${result.deleted === 1 ? "" : "s"}.`);
    } catch {
      setStatus("Could not check for old PRs.");
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="config-wide config-retention">
      <label>
        Delete Done PRs after (days)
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
        />
      </label>
      <button
        type="button"
        className="btn"
        disabled={checking || unsaved || !saved}
        onClick={() => void check()}
      >
        Check now
      </button>
      <small id="config-delete-help">
        Permanently deletes the conversation and issues of Done and untracked PRs.
        <br />0 or empty for unlimited.
      </small>
      {unsaved && <small>Save to use the new value.</small>}
      {status && <Toast message={status} onDone={dismiss} />}
    </div>
  );
}

function ConfigFields({
  settings,
  autoApprove,
  changes,
  setChanges,
}: {
  settings: SettingsView;
  autoApprove: boolean;
  changes: SettingsChanges;
  setChanges: (changes: SettingsChanges) => void;
}): ReactElement {
  const repoInputRef = useRef<HTMLInputElement>(null);
  const [newRepo, setNewRepo] = useState("");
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

  function textInput(
    key:
      | "defaultRepo"
      | "reviewerLogin"
      | "model"
      | "reasoningEffort"
      | "ghPath"
      | "codexPath"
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
      <Section name="UI" open>
        <label>
          Cursor
          <select
            value={current.cursor}
            onChange={(event) => change("cursor", event.target.value as SettingsFields["cursor"])}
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
            onChange={(event) => change("theme", event.target.value as SettingsFields["theme"])}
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
              change(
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
          saved={settings.deleteAfterDays}
          onChange={(value) => change("deleteAfterDays", value)}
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
              placeholder={
                changes.githubToken === ""
                  ? "Token will be removed"
                  : settings.hasGithubToken
                    ? "Token saved"
                    : "Optional"
              }
              value={changes.githubToken ?? ""}
              onChange={(event) => {
                const next = { ...changes };
                if (event.target.value) next.githubToken = event.target.value;
                else delete next.githubToken;
                setChanges(next);
              }}
            />
          </label>
          {settings.hasGithubToken && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                const next = { ...changes };
                if (changes.githubToken === "") delete next.githubToken;
                else next.githubToken = "";
                setChanges(next);
              }}
            >
              {changes.githubToken === "" ? "Keep saved token" : "Remove token"}
            </button>
          )}
          <small id="config-token-help">Used by the agent after restart.</small>
        </div>
      </Section>
      <Section name="Agent">
        <label className="config-check config-wide">
          <input
            type="checkbox"
            checked={current.autoApprove}
            onChange={(event) => change("autoApprove", event.target.checked)}
          />
          Auto mode
        </label>
        {!autoApprove && settings.autoApprove && changes.autoApprove === undefined && (
          <div className="config-wide">
            <button type="button" className="btn" onClick={() => change("autoApprove", false)}>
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
            />
          </label>
        ))}
        {textInput("model", "Model", "Codex default")}
        {textInput("reasoningEffort", "Reasoning level", "Codex default", {
          list: "config-reasoning-levels",
        })}
        <datalist id="config-reasoning-levels">
          {["minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"].map((level) => (
            <option key={level} value={level} />
          ))}
        </datalist>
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
          />
        </label>
        <label>
          Sandbox mode
          <select
            className="sandbox-select"
            value={current.sandboxMode}
            aria-describedby="config-sandbox-help"
            onChange={(event) => change("sandboxMode", event.target.value as AgentSandboxMode)}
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
              onChange={(event) => change("networkAccess", event.target.checked)}
            />
            Allow shell network access
          </label>
        )}
        <small id="config-sandbox-help" className="config-wide sandbox-help">
          {SANDBOX_HELP[current.sandboxMode]}
        </small>
        <small className="config-wide">
          Model, reasoning, and sandbox settings apply on the next agent turn.
        </small>
      </Section>
      <Section name="Tools">
        {textInput("ghPath", "gh path", "Find gh on PATH", { wide: true })}
        {textInput("codexPath", "Codex path", "Find codex on PATH", { wide: true })}
        <small className="config-wide">Tool paths apply after restart.</small>
      </Section>
      <Section name="Repositories">
        <div className="config-wide config-repos">
          {Object.entries(repositories).map(
            ([repo, repoSettings]) =>
              repoSettings && (
                <Section name={repo} key={repo} open independent>
                  <label>
                    Working directory
                    <input
                      placeholder="Path to a local checkout"
                      value={repoSettings.workingDirectory}
                      onChange={(event) =>
                        changeRepo(repo, { ...repoSettings, workingDirectory: event.target.value })
                      }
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
                    />
                  </label>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      repoInputRef.current?.focus();
                      changeRepo(repo, null);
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
  onClose,
  onSaved,
}: {
  autoApprove: boolean;
  onClose: () => void;
  onSaved: (changes: SettingsChanges) => void;
}): ReactElement {
  const dialog = useRef<HTMLDialogElement>(null);
  const [result, setResult] = useState<SettingsResult>();
  const [changes, setChanges] = useState<SettingsChanges>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dirty = Object.keys(changes).length > 0;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    let active = true;
    void window.reviewBuddy.getSettings().then(
      (result) => {
        if (active) setResult(result);
      },
      () => {
        if (active) setResult({ ok: false, error: "Could not load settings." });
      },
    );
    return () => {
      active = false;
      element?.close();
    };
  }, []);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (busy || !dirty || !result?.ok) return;
    setBusy(true);
    setError("");
    try {
      const saved = await window.reviewBuddy.saveSettings(result.revision, changes);
      if (saved.ok) onSaved(changes);
      else setError(saved.error);
    } catch {
      setError("Could not save settings.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="dialog config-dialog"
      aria-labelledby="config-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form onSubmit={(event) => void submit(event)} noValidate>
        <h2 id="config-title">Edit config</h2>
        <div className="config-sections">
          {result?.ok && (
            <ConfigFields
              settings={result.settings}
              autoApprove={autoApprove}
              changes={changes}
              setChanges={setChanges}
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
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={busy || !dirty}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
