import type { DatabaseSync } from "node:sqlite";
import type { RunnableMigration } from "umzug";

// Adopt the original unversioned schema, or create it on a fresh installation.
export const initial: RunnableMigration<DatabaseSync> = {
  name: "001-initial",
  async up({ context: db }) {
    db.exec(`
CREATE TABLE IF NOT EXISTS prs (
  key TEXT PRIMARY KEY,
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL,
  section TEXT NOT NULL,
  position INTEGER NOT NULL,
  head_sha TEXT NOT NULL DEFAULT '',
  last_reviewed_sha TEXT NOT NULL DEFAULT '',
  head_author TEXT NOT NULL DEFAULT '',
  ci_status TEXT NOT NULL DEFAULT 'none',
  ci_detail TEXT NOT NULL DEFAULT '',
  last_ci_result TEXT,
  threads_total INTEGER NOT NULL DEFAULT 0,
  threads_unresolved INTEGER NOT NULL DEFAULT 0,
  comment_count INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  triage_tag TEXT NOT NULL DEFAULT '',
  agent_thread_id TEXT NOT NULL DEFAULT '',
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_key TEXT NOT NULL,
  role TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_pr_key ON messages (pr_key, id);
CREATE TABLE IF NOT EXISTS pr_tags (
  pr_key TEXT NOT NULL,
  tag TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (pr_key, tag)
);
CREATE TABLE IF NOT EXISTS proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_key TEXT NOT NULL DEFAULT '',
  config_key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL
);
`);
  },
};
