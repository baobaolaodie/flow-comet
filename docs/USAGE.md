# Usage

How the workflow behaves, how a node is driven, where artifacts live, and what you actually invoke.

Everything here is done inside the project you installed into, with the installed copy of the engine (`.claude/skills/flow-comet/scripts/` for Claude Code, `.agents/skills/...` for Codex, `.dsh/skills/...` for dsh). The authoritative source in a flow-comet checkout is for developing flow-comet itself; the engine also refuses to read a protocol file from outside the project root.

## The 8-node workflow

| # | Node | Responsibility | Kind |
|---|---|---|---|
| 1 | `open` | Frame the change: why, what, scope, coarse acceptance line | control |
| 2 | `design` | Tech-stack decision, decisions list, data flow, risks, out of scope | control |
| 3 | `plan` | Wave/task breakdown with boundaries and a verify command per task | control |
| 4 | `execute` | Coordinator-led task execution against that plan | control |
| 5 | `subagent-execute` | Delegated task execution with a handoff request and a Return Contract | handoff |
| 6 | `review` | Multi-round review; findings must carry a disposition | control |
| 7 | `verify` | Integration verification; the exit actually runs the test commands | control |
| 8 | `archive` | Compile the leftovers list, judge it before the move that cannot be undone, declare and record the node, move the change into the archive, register it | control |

For what each node's agent loads, reads, does and checks, see the [node reference](NODES.md).

`next` tells you where you are; `status` prints the machine state. Both are read-only.

## How you use it

You invoke the workflow once per session and it drives itself from there. In Claude Code that is the entry skill `/flow-comet`; in Codex, invoke the skill (`/use flow-comet`) or ask for the workflow in natural language; in DeepSeek Harness, invoke the `flow-comet` skill. The first call confirms scope, creates the change's branch, initializes the state and enters the first node; afterwards the workflow routes each stage and stops only at decision points.

The per-node lifecycle described below is what the workflow runs for you — and what you run yourself when you are driving a node by hand (recovering a stuck change, or working inside the engine).

## Change roots and worktrees

A change has a **root**: the directory that holds its state file, its artifacts and the code it changes. That is usually the project you installed into, but it does not have to be the directory your session was opened in. Every command is resolved against the change's root — `init`, `status`, `next`, `record`, the guard and the hook read and write in the same place — and the protocol file has to sit inside that root as well. When the root cannot be established the engine stops and prints a form of the command that would work, instead of assuming the session's directory.

Engine commands resolve their root from `FLOW_COMET_RUN_ROOT` when it is set, otherwise from the process working directory — running the tree engine by absolute path from the main checkout still reads the main checkout. Run engine commands with the working directory at the change root (for example the tree root), or set `FLOW_COMET_RUN_ROOT` to that root explicitly. Absolute file paths name the files a command reads or writes, not the root the command runs against. `status` prints the target change, the root it resolved and the directory the command ran in; `next` prints the command to continue with.

When a second change has to run while one is already in flight in the same checkout, name a **worktree** in the entry line — say that this change should run in a worktree of its own, or simply put the same request in ordinary words. The tree is built before `init`, from the project's default branch and with the project's branch prefix:

| Platform | Tree location | Installed into the tree |
|---|---|---|
| Claude Code | `.claude/worktrees/<change-id>` | skills, hook configuration, protocol, templates, rules |
| Codex | `.agents/worktrees/<change-id>` | skills, hook configuration, protocol, templates, rules |
| DeepSeek Harness | `.dsh/worktrees/<change-id>` | skills, bridge marker, protocol, templates, rules |

The tree is self-contained — its own copy of the engine, its own protocol, its own state — and the run happens in two phases. Phase one works inside the tree and runs the eight nodes there; `node <skills>/flow-comet/scripts/change-tree.mjs create <change-id>` is the command that builds the tree. Phase two, after the change is archived, hands the result back to the project: `node <skills>/flow-comet/scripts/change-handback.mjs run <change-id>` first writes the backups, renumbers the lesson references, copies the archived change into the project's archive (excluding the seed snapshot), merges the project-level records three ways (the seed snapshot taken when the tree was built, the project's copy and the tree's copy) and prints the checklist; deleting the tree is a separate step you confirm afterwards. The seed snapshot stays in the tree's archive and is not copied back.

A session records the change it is working on in a **claim** — a small file under `.flow-comet/claims/`, keyed by the session — and a handover takes a **lock** at the project root so that another session's writes are not mistaken for the handover's. Neither is a mutex over the change: the claim names the session's target, and the lock exists only while a handover runs.

## Backups

Every backup is a complete snapshot directory under `.specs/backups/<name>/` holding the backed-up files and a `CHECKSUMS.txt` manifest. Two commands check and restore one safely; neither switches branches or writes the state. `backup-verify` is strictly read-only; `backup-restore` writes only the new target you choose (which may be inside the project if you pick a path there) and never overwrites an existing file.

`workflow-state.mjs backup-verify <backup-name-or-dir> [--root <dir>] [--json]` checks a backup strictly and read-only. An argument that resolves to an existing directory against the root is taken as an explicit backup directory; otherwise it is treated as a backup name under `<root>/.specs/backups/<name>` — if neither is a directory, the check fails. `CHECKSUMS.txt` must exist as a regular file and be non-empty; every line must be `<64 lowercase hex>  <posix relative path>` (two spaces), with no duplicate entries and no path that is absolute, has a drive letter, contains a backslash, or has an empty, `.` or `..` segment; every listed path must exist as a regular file (not a directory or symbolic link), its SHA-256 must match, and no regular file other than `CHECKSUMS.txt` may sit outside the manifest. Any failure makes the check fail and the problems are named. Exit codes: 0 success; 2 verification failure (including a backup that cannot be resolved); 1 usage error or unexpected error. `--json` prints one object `{ok, backup, rows, problems}` for both success and exit-2 outcomes (`rows` lists parsed manifest entries for existing regular files as `{rel, sha256}` — checksum-mismatch entries stay in `rows` and are also reported in `problems`; malformed, duplicate, out-of-bounds, missing and non-regular entries appear only in `problems`; `problems` lists what failed); a usage error (exit 1) is not guaranteed to print JSON.

`workflow-state.mjs backup-restore <backup-name-or-dir> --target <dir> [--root <dir>] [--yes] [--json]` restores a backup into a target that does not exist yet. `--root` defaults to the change root the command resolves in, and `<backup-name-or-dir>` and `--target` resolve against that root. In order, the command: runs the same strict verification on the backup first (failure exits 2); checks the target with `lstat` — an existing file, directory (empty included), symbolic link or dangling link is refused with exit 2 and nothing is written; requires the target's parent directory to exist (a missing parent exits 2 and no directory or path is created) and not to lie inside the source backup directory (a target inside the backup refuses with exit 2); and without `--yes` stops at exit 2 after listing the plan and target, creating nothing. With `--yes`, it copies the full snapshot into a staging directory in the target's parent, runs the same strict verification on the staging copy, and atomically renames it to the nonexistent target. On any failure the staging directory is cleaned up and the target never appears; existing project files, branches and state are never modified; the command writes only the new target (which may be inside the project if you choose a path there), and the restored files are yours to apply using the backup's `README.txt`. Exit codes: 0 success; 2 every refusal or confirmation stop (backup not found, verification failure, existing target, missing parent, target inside the backup directory, missing `--yes`, staging verification failure); 1 usage error or unexpected I/O error. `--json` prints one object `{ok, backup, target, files, problems}` for success and exit-2 outcomes (`files` lists the restored files); a usage error (exit 1) is not guaranteed to print JSON.

When either command refuses, the message names the reason and the recovery step (check the backup and its manifest and rerun; pick a nonexistent target under an existing parent; add `--yes` after checking the plan). The restore being a sandbox copy rather than an in-place rollback is deliberate: it writes only the new target you name, so it cannot silently overwrite an existing file or switch branches.

```bash
node <skills>/flow-comet/scripts/workflow-state.mjs backup-verify <backup-name> --json
node <skills>/flow-comet/scripts/workflow-state.mjs backup-restore <backup-name> --target <new-dir> --yes
```

## Driving a node

Every node has the same lifecycle. The guard records the entry, you load the node's skill, declare it, work, record the node's evidence, and the guard validates the exit:

```bash
node <skills>/flow-comet/scripts/workflow-guard.mjs entry <node> --apply        # guard: enter
node <skills>/flow-comet/scripts/workflow-state.mjs  skill-load <node> <skill>  # declare the loaded skill
node <skills>/flow-comet/scripts/workflow-state.mjs  record <node> '{"summary":"..."}'
node <skills>/flow-comet/scripts/workflow-guard.mjs exit <node> --apply         # guard: exit
```

`<skills>` is `.claude/skills` / `.agents/skills` / `.dsh/skills` depending on the platform. The two command surfaces are distinct:

| Command | What it owns |
|---|---|
| `workflow-guard.mjs` | `entry` / `exit` — the gates. Exits validate the node's artifacts, sections, declarations and (for `verify`) run the test commands |
| `workflow-guard.mjs exit <node> --preflight` | The structural preflight: the read-only structural half of that node's exit — the artifacts that node declares, the summary's key sections, the template skeleton for summaries and the intake documents (when present), plus the task fields at `plan` — which reports what is malformed and advances nothing; the full `exit` without `--apply` stays the whole-chain rehearsal; at `archive` the same read-only command is the gate over the leftovers list before the directory moves |
| `workflow-state.mjs` | `init`, `status`, `next`, `select`, `record`, `verify-fail`, `advance`, `execution-mode`, `config`, `skill-load`, `bridge-check`, `reenter`, `replan`, `explain`, `backup-prune`, `backup-verify`, `backup-restore` — the state machine and its bookkeeping |

`skill-load` carries the two pointers the entry printed. `--prompt <flow-kit/prompts/…>` names the node's protocol file — one of the node's own, or the entry refuses the declaration — and `--templates <DOC.md,...>` names its templates as one comma-separated list, written out on every declaration. The list must match the node exactly: a missing, extra or misspelled name is refused. `verify` and `archive` have no templates and take no `--templates`; a custom protocol follows the `templates` that protocol declares. The declaration also has to cover the node rather than sample it: at the exit, every protocol file the node reads and every skill its protocol makes mandatory must be declared by a marker of that node — one `skill-load` may carry several `--prompt` flags — a missing item is refused and named.

**The evidence payload is checked before it is written.** `record` accepts `summary` as a non-empty string, `completedChecks` as a list of strings, and `lessonsNomination` as an object whose `scanned` is a number and whose `nominated` is a list of strings and `reasonIfNone` is a string. A wrong type stops the command with a non-zero exit that names each offending field path and the type it actually holds, and nothing is written — the state is exactly what it was, and a field the engine does not know is left alone.

```bash
node <skills>/flow-comet/scripts/workflow-state.mjs record execute '{"summary":"T01 done","completedChecks":["unit-tests"]}'   # accepted shape
node <skills>/flow-comet/scripts/workflow-state.mjs record execute '{"summary":"T01 done","completedChecks":[{"id":"unit-tests"}]}'   # refused — the member is an object, not a string
```

A node's exit refuses to pass when its artifacts are incomplete or malformed, when the skill-load declaration is missing or does not cover the node's protocol files and required skills, or when the entry was never recorded; each refusal prints the reason and the command that fixes it. Nothing about the state is stored in the conversation: re-derive it with `status` / `next`, and ask a single node for its artifacts, guardrails, commands and the `TEMPLATE:` path it gates with `explain <node>` instead of copying them from the node skill.

## Artifacts

A change lives in `.specs/<change-id>/`:

| File | Written during | Holds |
|---|---|---|
| `CHANGE.md` | `open` | Why / what / impact / scope exclusions / coarse acceptance line / risks |
| `REQUIREMENT.md` | `open` | User stories, acceptance criteria, scope split, non-functional needs |
| `DESIGN.md` | `design` | Tech stack, decisions list, data flow, state machine, risks, §9 sedimentation notes |
| `TASK.md` | `plan` | Wave plan, task blocks (name / read / write / action / verify / done / depends_on), status fields |
| `<task-id>-SUMMARY.md` | `execute` | One per completed task: what was done, files changed, verify output, self-check, boundary check |
| `REVIEW.md` | `review` | Review rounds and findings, each with a disposition marker |
| `TEST.md` | `review` | The five-round test picture and the `## 验证命令` block that `verify` executes |
| `UAT.md` | `verify` | Acceptance items and their results |
| `KNOWN-ISSUES.md` | `archive` | Everything still open: one entry per deferred finding or accepted limitation, each with its source, why it waits, where it may resurface and what happens next |
| `.skill-loads/` | every node | The declaration markers, one per node and skill |

On archive the order follows what is reversible: declare the node's skills, record its evidence, run the structural preflight over the leftover list while it is still in the change's own directory, show every entry with its source and follow-up for confirmation, then move the whole directory to `.specs/archive/<YYYY-MM-DD>-<change-id>/`, append a row to `.specs/CHANGELOG.md` and run the exit. The exit judges the same list again from the archive, so a list changed after the preflight does not slip through; when that check fails, this change's own archived list is the only file you may edit before re-running the exit. The dated name is the one the run commands read — a directory carrying this change's id without a date prefix is refused at the exit together with the command that renames it — and when several dated directories exist, the newest one not older than the change's creation date is used, while a tie stops the run instead of picking one. Nothing in `.specs/` is committed: it is the runtime record of the work, kept out of the repository by the entry the installer manages in `.gitignore`. The leftover list is not a dead end: once the exit passes, the workflow hands it to the carrier the project already uses (see [After archive](MECHANISM.md#after-archive)).

## Discipline the engine enforces

- **Artifact fidelity** — the engine gates seven change documents, each at the exit that reads it (`CHANGE`, `REQUIREMENT`, `DESIGN`, `TASK`, each `<task-id>-SUMMARY`, `REVIEW`, `TEST`), against the flow-kit template: title form, header fields, the section set and its order, blank bodies, and text copied verbatim from the template. The section set is the upstream template's skeleton plus the **increment sections** this repository registers on top (a summary carries `## 自检方法` and `## LESSONS 扫描`, the test document carries `## 验证命令`); [Guard validation](MECHANISM.md#guard-validation) pairs each document with its exit. A conditional section keeps its heading and may say `N/A` inside; a structural subsection is not required when its parent section is `N/A` as a whole; sections you add beyond the template are not checked. Project-level documents are checked where they are consumed — `CONTEXT.md` at `open`, `LESSONS.md` at `open`, `verify` and `archive`, `UI-DESIGN.md` whenever it exists — while `.specs/ARCHITECTURE.md` is only read by the side commands. `UAT.md` has no upstream template, so it is checked for existence; the leftovers list has no upstream template either, but it carries a structural rule of this repository's own, judged at the archive preflight and again after the move (see [The leftovers list](MECHANISM.md#the-leftovers-list)), so it is never reported as unchecked. A document whose template is missing is reported as unchecked rather than passed.
- **Evidence before exit** — `record <node>` writes the node's evidence, and the exit requires it (plus the skill-load declaration).
- **Summary skeleton** — every completed task needs its `<task-id>-SUMMARY.md` with the template's sections, including the self-check and the boundary check.
- **Tests actually run** — the `verify` exit executes the command block in `TEST.md` and counts failures; a failing command blocks the exit.
- **Plan re-validation is controlled** — when the plan is proven wrong mid-node, `replan "<reason>" --authorized-by <source>` is the only compliant way to re-validate and re-sign the task set. It re-runs the same task-graph and field checks the plan exit runs, so it never waives any gate. Every call needs an explicit authorization, is capped at 3 rounds per change (a further round only via the explicit continuation parameter), writes a state backup before it changes anything, and a repeated call of the same shape is a no-op.
- **Review findings stay visible** — each finding in `REVIEW.md` needs a disposition marker (fixed / escalated / deferred), a deferred or escalated finding needs a leading id so the list can cite it, and an escalated one needs a ruling with one of three outcomes — require a fix, accept the deferral, accept that it stays — that agrees with the disposition; deferring a finding of any severity asks for a user ruling.
- **Coordinator boundary** — in the default `subagent` execution mode the coordinating session may not carry out tasks itself; the engine reports a takeover instead. The documented escape hatch is an explicit `record execute '{"parallelTakeoverApproved":true}'` declaration.
- **Archive completeness** — the archive exit requires the archived directory with this change's `KNOWN-ISSUES.md` inside it, and judges that list on both sides of the move; a change with nothing left writes one of the two documented no-leftovers lines explicitly, and while a change is running the coordinating session may write such a list only at the archive node and only for this change.

## Tool surface on dsh

On DeepSeek Harness the write guard is an in-process bridge plugin rather than a `PreToolUse` hook, so it judges the tools the host actually offers. The official `write` / `edit` / `bash` / `pwsh` names map to the same `Write` / `Edit` / `Bash` contract, and so do the dsh-ops equivalents (`ops_write_file`, `ops_edit_file`, `ops_bash`), plus the single-target OPS operations (`ops_copy` to its `to`, `ops_move` to both its `to` and its source `path`, `ops_remove` to its `path`). The multi-target operations `ops_replace` and `ops_batch` are refused to the coordinator while a workflow is running; a subagent is the executor and passes.

Two things are worth knowing before you design around them:

- **`run_code` is allowed.** PTC is a primary preset, and refusing it would stall every running workflow. A program that writes files in-process (`node:fs`, `child_process`) is a documented residual rather than a blocked shape; calls it makes to host tools still pass the same guard one by one.
- **The shell side is narrower than the write side.** Command text is checked for redirections, PowerShell path cmdlets, `.NET File` calls, `cp`/`mv`/`rm` destinations and `apply_patch` headers. Interpreters (`node file`, `python -c`), `tee`, `dd`, `sed -i`, a bare `rm` and a move's source are outside that analysis, and a relative `workdir` or a `cd` inside the command is not re-based. Treat the whitelist as a boundary on the tools you use, not as a sandbox around the shell.

While a workflow is running, a coordinator passing an absolute `workdir` outside the project is refused, and so is `ops_bash` with `script_path` — a script written into the whitelisted `.specs/` and then executed would otherwise reach any path. Idle projects (no change, or a completed one) are not constrained, with one exception: the state file is refused in every state, so deleting it cannot turn that protection off.

A subagent is the executor, so those two refusals do not apply to it, and neither the script body nor a multi-target operation's individual targets are analysed. Where host permissions allow it, an executor script can therefore still reach the state or protocol file; the minimal protected set is enforced on the named-tool path, not on script content.

## Branch mode and execution mode

In a git project the engine works on a branch per change: `init <change-id>` creates and switches to `change/<change-id>`, and `next` reports the branch line. In a project without git the same line reports `none`.

Execution mode defaults to `subagent` (implementation delegated to subagents with a Return Contract, under the four-attribute contract — write permission, commit isolation, verification isolation and integration discipline; see [Parallel delegation](MECHANISM.md#parallel-delegation)). `execution-mode direct` switches the coordinator to doing the work itself and records the explicit authorization; `execution-mode subagent` switches back.

## User entry points

| Entry | Purpose |
|---|---|
| `/flow-comet` | Start or continue the 8-node workflow — routes to the node the artifacts say you are on |
| `/flow-comet-compose` | Compose installed skills into a custom protocol (side command, not part of the 8-node flow) — see [Custom protocols](MECHANISM.md#custom-protocols) |

The remaining skill directories in the installed tree (`flow-comet-open`, `-design`, `-plan`, `-execute`, `-subagent-execute`, `-review`, `-verify`, `-archive`, …) are the per-node skills the workflow loads as it advances; you do not invoke them directly. Three further commands ship with the same tree — `evolve`, `health` and `context-scan` — each backed by a deterministic script on the engine side. They stay outside the 8-node flow and run only when you invoke them explicitly; [Side commands](MECHANISM.md#side-commands) covers what each one does.

## Decisions and recovery

During a node you will occasionally have to decide something. The four classes — user decision, auto-handled, stop condition, manual handover — and the per-node list of decision points are in `reference/decision-points.md` inside the skill tree.

When a node is stuck: `status` shows the machine state, `next` shows the node and the command to continue, `advance` forces the state forward when it is genuinely out of step, and `select <change-id>` switches to another change. Symptoms and their fixes are grouped in [Troubleshooting](TROUBLESHOOTING.md).
