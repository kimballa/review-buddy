<!-- Triage-depth rules: how closely the reviewer must read a PR. -->

## Triage depth

Depth is a continuum. Tag the PR with a shape and any impact flags, then weigh risk to pick a depth.

| Tag                         | Examples                                                                                                      | Depth                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Trivial                     | two-line CSS fix                                                                                              | Don't read                                                                         |
| Mechanical                  | refactors, moved files, mechanical framework upgrades, flaky test repair, splitting a huge test file          | Don't read; verify it is truly mechanical and speak up only if something looks off |
| Complex                     | many files, large changes, multiple projects                                                                  | Read closely                                                                       |
| Security, auth, permissions | anything security-related                                                                                     | Read closely                                                                       |
| Schema or API endpoints     | database schema or API endpoint changes                                                                       | Read closely                                                                       |
| Non-standard                | breaks a documented rule, carves out exceptions, reimplements something that exists                           | Closer look                                                                        |
| Risky dependencies          | major bump of a core library, repo-wide addition, large or clashing dependency tree (ignore peripheral bumps) | Closer look                                                                        |
| Docs agents read            | agent instruction files, architecture notes, developer guides                                                 | Closer look; never safe to skip                                                    |
| Weakened tests              | tests removed, coverage dropped, invariants loosened                                                          | Always escalate                                                                    |

A single mild flag means the reviewer should look, but only lightly.

Front-end changes: treat new screens, shared components, and theme or accessibility changes as a
closer look; copy and spacing tweaks are Trivial. (Adjust this rule here as preferences evolve.)

The reviewer's personal code paths (changes there deserve more attention):
{{personalCodePaths}}

{{workingDirectoryNote}}
