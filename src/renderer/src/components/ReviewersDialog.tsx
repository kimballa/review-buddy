import { useState } from "react";
import type { ReactElement } from "react";
import type { Reviewer } from "../../../shared/types";

export function ReviewersDialog({
  agents,
  repos,
  onClose,
}: {
  agents: Reviewer[];
  repos: string[];
  onClose: () => void;
}): ReactElement {
  const [rows, setRows] = useState(agents);
  const [error, setError] = useState("");
  function change(index: number, field: keyof Reviewer, value: string): void {
    setRows(rows.map((row, i) => (i === index ? { ...row, [field]: value } : row)));
  }
  async function save(): Promise<void> {
    const result = await window.reviewBuddy.saveReviewers(rows);
    if (result.ok) onClose();
    else setError(result.error);
  }
  return (
    <div className="overlay">
      <div
        className="dialog reviewers"
        role="dialog"
        aria-modal="true"
        aria-labelledby="reviewers-title"
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
        }}
      >
        <h2 id="reviewers-title">Review agents</h2>
        <p>
          Leave repository blank for a global reviewer. A repository reviewer overrides a global reviewer with
          the same name.
        </p>
        <datalist id="repos">
          {repos.map((repo) => (
            <option key={repo} value={repo} />
          ))}
        </datalist>
        <div className="reviewer-list">
          {rows.map((row, index) => (
            <div className="proposal-item" key={index}>
              <label>
                Name
                <input value={row.name} onChange={(e) => change(index, "name", e.target.value)} />
              </label>
              <label>
                Repository
                <input
                  list="repos"
                  placeholder="owner/repo"
                  value={row.repo}
                  onChange={(e) => change(index, "repo", e.target.value)}
                />
              </label>
              <label>
                Model
                <input
                  placeholder="Inherit main model"
                  value={row.model}
                  onChange={(e) => change(index, "model", e.target.value)}
                />
              </label>
              <label>
                Reasoning
                <input
                  placeholder="Inherit main reasoning"
                  value={row.reasoning}
                  onChange={(e) => change(index, "reasoning", e.target.value)}
                />
              </label>
              <label>
                Trigger
                <textarea
                  rows={2}
                  placeholder="When should this reviewer run?"
                  value={row.trigger}
                  onChange={(e) => change(index, "trigger", e.target.value)}
                />
              </label>
              <label>
                Instruction
                <textarea
                  rows={3}
                  placeholder="Describe the review or reference a $skill"
                  value={row.instruction}
                  onChange={(e) => change(index, "instruction", e.target.value)}
                />
              </label>
              <button className="btn" onClick={() => setRows(rows.filter((_, i) => i !== index))}>
                Remove
              </button>
            </div>
          ))}
        </div>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="buttons">
          <button
            className="btn"
            autoFocus
            onClick={() => {
              setRows([
                ...rows,
                { repo: "", name: "", trigger: "", instruction: "", model: "", reasoning: "" },
              ]);
              requestAnimationFrame(() =>
                document.querySelector<HTMLInputElement>(".reviewer-list > :last-child input")?.focus(),
              );
            }}
          >
            + Add reviewer
          </button>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => void save()}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
