import { useRef, useState } from "react";
import type { ReactElement } from "react";
import type { Reviewer, ReviewerModel } from "../../../shared/types";

export function ReviewersDialog({
  agents,
  repos,
  onClose,
}: {
  agents: Reviewer[];
  repos: string[];
  onClose: () => void;
}): ReactElement {
  const [baseline] = useState(agents);
  const [rows, setRows] = useState(() => baseline.map((agent, id) => ({ id, agent })));
  const nextId = useRef(baseline.length);
  const [error, setError] = useState("");
  function change(index: number, edit: Partial<Reviewer>): void {
    setRows(rows.map((row, i) => (i === index ? { ...row, agent: { ...row.agent, ...edit } } : row)));
  }
  function changeModel(index: number, edit: Partial<ReviewerModel>): void {
    change(index, { codex: { ...rows[index].agent.codex, ...edit } });
  }
  async function save(): Promise<void> {
    const result = await window.reviewBuddy.saveReviewers(
      rows.map((row) => row.agent),
      baseline,
    );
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
          ReviewBuddy can launch custom review agents based on criteria you specify. Review agents reply to
          you privately here in ReviewBuddy. You decide what to share on GitHub.
        </p>
        <datalist id="repos">
          {repos.map((repo) => (
            <option key={repo} value={repo} />
          ))}
        </datalist>
        <div className="reviewer-list">
          {rows.map(({ id, agent: row }, index) => (
            <details key={id} open={id >= baseline.length}>
              <summary>
                <strong>{row.name.trim() || "New reviewer"}</strong>
                <span>{row.repo.trim() || "Global"}</span>
              </summary>
              <div className="reviewer-fields">
                <label>
                  Name
                  <input
                    autoFocus={id >= baseline.length}
                    placeholder="New migration reviewer"
                    value={row.name}
                    onChange={(e) => change(index, { name: e.target.value })}
                  />
                </label>
                <label>
                  Repository
                  <input
                    aria-describedby={"repo-help-" + id}
                    list="repos"
                    placeholder="owner/repo"
                    value={row.repo}
                    onChange={(e) => change(index, { repo: e.target.value })}
                  />
                  <small id={"repo-help-" + id}>Leave blank for a global reviewer</small>
                </label>
                <label>
                  Trigger
                  <textarea
                    rows={2}
                    placeholder="When should this reviewer run?"
                    value={row.trigger}
                    onChange={(e) => change(index, { trigger: e.target.value })}
                  />
                </label>
                <label>
                  Instructions
                  <textarea
                    rows={3}
                    placeholder="Describe the review or reference a $skill"
                    value={row.instruction}
                    onChange={(e) => change(index, { instruction: e.target.value })}
                  />
                </label>
                <label>
                  Model
                  <input
                    placeholder="Inherit main model"
                    value={row.codex.model}
                    onChange={(e) => changeModel(index, { model: e.target.value })}
                  />
                </label>
                <label>
                  Reasoning
                  <input
                    placeholder="Inherit main reasoning"
                    value={row.codex.reasoning}
                    onChange={(e) => changeModel(index, { reasoning: e.target.value })}
                  />
                </label>
                <button className="btn" onClick={() => setRows(rows.filter((_, i) => i !== index))}>
                  Remove
                </button>
              </div>
            </details>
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
                {
                  id: nextId.current++,
                  agent: {
                    repo: "",
                    name: "",
                    trigger: "",
                    instruction: "",
                    codex: { model: "", reasoning: "" },
                    claude: { model: "", reasoning: "" },
                  },
                },
              ]);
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
