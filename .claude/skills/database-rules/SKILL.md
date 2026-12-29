---
name: database-rules
description: Rules for ReviewBuddy's SQLite database. Use before adding or changing a table, column, index, view, migration, or SQL query (src/core/migrations/, store.ts, readIssues.ts, mcp/mcpServer.ts).
---

# ReviewBuddy database rules

State lives in one SQLite file, `$XDG_DATA_HOME/ReviewBuddy/state.sqlite`, opened with `node:sqlite`.

## Schema rules

1. **Every table has `id INTEGER PRIMARY KEY AUTOINCREMENT`**, including join tables, queues and the
   migration ledger.
2. **Tables associate only by integer ids**, never by text. A foreign key to `foos.id` is named
   `foo_id` and declares `REFERENCES foos(id)`. Add a role prefix when a table needs more than one
   (`review_update_message_id`, `launched_reviewer_id`).
3. **Each table has its own key space, with no aliasing.** A column holds ids from exactly one table.
   Never write a column that means "a PR id or a chat id". Records that PRs and chats share point at
   `conversations`, whose rows each own exactly one of `pr_id` or `chat_id`. String keys stay disjoint
   too: chat keys start with `chat:`, PR keys are `owner/name#number`.
4. **Data is normalized.** Store each fact once.
   - Don't store what can be derived: `prs.key` is a generated column, a chat is done when `done_at`
     is set, and an issue response finds its PR through its issue.
   - Don't copy a label onto many rows: `reviewers` holds each name, and messages refer to it.
   - Structured records get columns, and lists get tables.
   - A repeated id is acceptable only to enforce a constraint: `pending_chat_reviews.pr_id` allows
     one pending review per PR, and its `message_id` is unique too.
5. **Date and time columns are declared `DATETIMETZ`** and end in `_at`, `_on` or `_seen`. Write
   instants as UTC ISO-8601 (`toISOString()`, or `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`), never
   `CURRENT_TIMESTAMP`, which omits the zone. Calendar days (`last_seen`, `shown_on`) are the user's
   local `YYYY-MM-DD`. SQLite stores all of these as text. Don't use `STRICT` tables, which reject
   the type name.
6. **Keep the unique indexes the app relies on**, such as `prs.key`, `chats.key`,
   `(pr_id, tag)`, and `(conversation_id, tool_call_id)`.

## JSON columns

A JSON value is fine when it:

- is read and written as a whole, is temporary or varies in shape, and nothing filters, joins or
  references it; or
- is controlled externally, such as tool call data; or
- is inherently complex, recursive data.

Anything else gets columns or tables. The current JSON columns:

| Column | Why JSON |
| --- | --- |
| `prs.deferred_follow_up` | Temporary pending work. Its issue ids are not enforced by a foreign key. |
| `pending_chat_reviews.automatic_plan` | A nested restart checkpoint, deleted with the review. |
| `proposals.value_json` | The shape depends on the config key. |

`messages.tool_input` and `tool_output` hold external tool data, stored as text.

## Layout

- `conversations` owns a PR or a chat, and the agent's current thread (`agent_thread_id`).
- `messages`, `reviewers`, `agent_threads`, `proposals` and tips refer to `conversations`.
- `issues`, `pr_tags`, `patch_files` and `pending_chat_reviews` refer to `prs`; `issue_responses`
  refers to `issues`.
- `agent_threads.platform` is the agent that owns a thread; another agent cannot resume it.
  `on_platform` marks threads that agent keeps, which are archived and deleted with their
  conversation. Ephemeral and missing threads stay as rows with `0`.
- `agent_threads.superseded_at` marks a thread its conversation no longer uses, after a reset, a move
  to another platform, or a change to the agent's tools. It stays archived until the conversation is deleted.
- `conversations.history_after_message_id` is the last reset. Agents are never sent messages up to it.
- The views `conversation_keys` (id to string key) and `message_entries` (messages with reviewer
  names and thread id) are for reading. Write to the tables.

The app names conversations by string key. `Store` and the MCP server translate keys to ids inside
SQL; ids stay in the database layer except where the app already uses them (messages, issues,
responses, proposals).

## Queries

- Pass values as `?` parameters. Call `store.transaction()` for multi-statement writes; it nests.
- Prefer `ON CONFLICT DO NOTHING` to `INSERT OR IGNORE`, which also silently skips `NOT NULL`
  violations, such as a key that matches no conversation.
- `mcp/mcpServer.ts`, `readIssues.ts`, `readPrs.ts` and `cli/` read the database outside `Store`.
  Update them with it.
- A new table that refers to conversations, PRs or messages needs a delete in
  `Store.deleteConversation`, ordered so referring rows go first.

## Migrations

- Add a forward-only Umzug migration in `src/core/migrations/` and register it last in `index.ts`.
  Never rename, reorder or edit a released one; the ledger must match the list.
- `migrate()` runs all pending migrations in one transaction with foreign keys off, then runs
  `PRAGMA foreign_key_check` before committing. Don't begin or commit inside a migration.
- To change a constraint or a column type, rebuild the table (see `rebuild` in `integerKeys.ts`):
  create `t_new`, copy the rows with their ids, drop `t`, rename. `REFERENCES` clauses name the final
  table.
  - Drop views before a rebuild and recreate them after, or the rename fails.
  - Recreate the table's indexes.
  - Restore its row in `main.sqlite_sequence` so ids are not reused. Say `main.`: a temporary table
    with `AUTOINCREMENT` creates a second `sqlite_sequence` that shadows it.
- Keep existing data. Null or drop dangling references deliberately, and log what is dropped.
- An agent can fix a thread's tools when it starts, as Codex does. After changing them, clear
  `conversations.agent_thread_id` so the next turn starts a new thread.
- Migrations run on the developer's real database under `pnpm dev`. Until one is final, use
  `pnpm demo` or a temporary `XDG_DATA_HOME`: an applied migration never runs again.

## Testing

In `tests/store.test.ts`:

- Test a migration by applying `migrations.slice(0, migrations.indexOf(yours))`, inserting old-shape
  rows, then opening the `Store` and checking the data.
- Add its name to the expected ledger.
- "follows the database rules in every table" checks ids, foreign keys and `DATETIMETZ`. Only ids
  assigned outside the database belong in its `external` list.

## Maintenance

- The database uses WAL mode. To copy it, quit the app, or use `sqlite3 state.sqlite ".backup copy"`.
- `statePermissions.ts` keeps the files private. Don't open extra descriptors on them; closing one can
  drop SQLite's locks.
- The review-service and Codex project lock databases hold no tables. The first keeps its owner's
  process id in the header (`reviewServiceLock.ts`).
