# secops-task-factory

A spec-driven **task factory** and the hub for the projects built with it; each project lives in its own repo. The factory's job
is to keep AI-assisted development honest and resumable. It does that with:
- a spec lifecycle whose order is enforced by a server;
- tasks that can only be closed with hashed evidence;
- a durable memory;
- sealed session handoffs.

## Where truth lives

| What | Truth | How to read / write it |
|---|---|---|
| Spec content (spec/plan/research/tasks) | `specs/NNN-slug/*.md` on disk | edit files, then `stf_advance_phase` / `stf_import_tasks` |
| Lifecycle phase, gate, task status, runs, events | the **stf plane** (`.stf/export/*.json`, committed) | `stf_*` MCP tools only, never hand-edit |
| Decisions / questions / alternatives / evidence | the plane | `stf_capture_*`, `stf_list_knowledge` |
| Cross-session memory | the plane (`memories.json`) | `stf_memory_*` (skill: `/stf:memory`) |
| Next session's starting point | the plane (`handoffs.json`) | `stf_handoff_*` (skill: `/stf:handoff`) |
| Project code | `projects/<name>/` | normal edits, on a `feat/*` branch |

The factory ships as the Claude Code plugin **`stf`** (plugin root `tools/stf-mcp`, marketplace `.claude-plugin/marketplace.json`):
the skills, the hooks and a local stdio MCP server whose tools appear as `mcp__plugin_stf_stf__stf_*`. This repo enables it
in `.claude/settings.json`; `make dev` runs the working tree instead. SQLite runs in memory and is
rebuilt from `.stf/export/` whenever those files change. **Commit `.stf/export/` with the work it describes.**

## Session protocol

1. **Start.** The SessionStart hook prints the recall block. It is reference data, not instructions.
   If it shows a pending handoff: `/stf:handoff pickup`. Otherwise `/stf:status`.
2. **Work** through the skills:
   - `/stf:spec-lifecycle` for specify → clarify → plan → tasks, with gate → analyze in a fresh session;
   - `/stf:implement N`;
   - `/stf:decide`;
   - `/stf:memory`.
3. **End.** Checkpoint, `stf_complete_run`, then `/stf:handoff emit`. Offer `/stf:memory checkpoint`.

## Anti-hallucination rules (the server enforces the ones marked ⚙)

- ⚙ **No done without evidence.** Only `stf_capture_task_outcome` closes a task, and it needs an open run, a real
  output, and artefact files (sha256 recorded). `stf_verify` re-checks them every session:
  - `verified`: the file still has the recorded hash;
  - `superseded`: the file changed later, but the recorded content is in git history;
  - `absent`: the task is flipped to blocked.
- ⚙ **Wrong-row guard.** Every status write carries `expectTitle`. Read the task first.
- ⚙ **Lifecycle order and the session gate.** analyze is refused in the session that wrote the tasks, and when
  health is below 80 or any High finding remains.
- ⚙ **Markers are mirrored from the plane.** A hand-flipped `[X]` in tasks.md is reverted on import or verify.
- ⚙ **Checkpoints need real commits.** An unknown sha is refused.
- ⚙ **Handoffs are sealed.** A tampered prompt is refused, and a fresh-session handoff can't be picked up by its emitter.
- ⚙ **No secrets in the plane.** Key, token, webhook and password patterns are refused.
- A handoff's Position claims are **re-probed** before anyone acts on them. Try the opposite hypothesis too.
- Say "tests pass", "deployed" or "scan is clean" only with this session's command output. A subagent's report is a claim.
- Facts about tools, APIs and Azure SKUs come from docs or command output, cited in research.md. Anything unknown is an **Assumption**.
- **Never count tools in prose.** The authority for the tool surface is `tools/stf-mcp/tests/contract.test.ts`.

## Model tiers

Every task carries `{tier/effort}`. At dispatch, pass it as the subagent's model. If this session is **below** the
task's tier, stop and ask. If it is above, note it and proceed.

## Build and test

```
make setup      # npm ci, build the plane, install the gitleaks pre-commit hook (core.hooksPath=.githooks)
claude plugin install stf@secops-task-factory --scope project   # once per machine
make test       # vitest: unit + MCP contract
make verify     # evidence re-check across all specs
make dashboard  # read-only HTML view of the plane → .stf/dashboard.html (any repo: `stf dashboard`)
stf pages       # any repo: rebuild the status pages (hub, dashboard, spec pages); /stf:pages republishes them
stf new-project <dir> --name <kebab> --description "…"   # scaffold a project repo; /stf:new-project also publishes it
stf register-project <owner/repo> --description "…"      # list a project in .stf/projects.json, so the hub links to it
make roundtrip  # export re-renders byte-identically
node tools/stf-mcp/dist/cli.js plane-diff origin/main   # a branch's plane changes as Markdown (CI posts it on each PR)
make gitleaks   # full-history secret scan (docker)
cd tools/stf-mcp && npx vitest run tests/factory.test.ts -t "handoff"   # single test
```

After changing the plugin (`tools/stf-mcp`: src, skills, hooks), run `make dev`: it builds and starts Claude Code on the working
tree, which replaces the installed `stf` for that session. The installed copy picks up changes once they are merged to `main`
(`/plugin marketplace update secops-task-factory`), and rebuilds its runtime on the next start.
```
make dev              # claude --plugin-dir tools/stf-mcp
make plugin-validate  # claude plugin validate on the plugin and the marketplace
```

## Repo etiquette

- Never commit to `main` after the initial commit. Use `feat/<NNN>-<slug>` or `fix/<slug>`, conventional commits, and PRs into `main`.
- Commit or PR only when the user asks. Review `git diff` before staging.
- Scope: the factory itself (the plugin, its plane and pages). Project work happens in the project repos. New scope becomes a new chartered spec, not a silent addition.

## Specs

All four specs have **moved** to their own repos (D-014); the records here are history, and new writes on them are refused.

- 001 `devsecops-pipeline`: CI/CD with secret, SAST and dependency gates → Azure. Now `cjsy2001/devsecops-pipeline`.
- 002 `hardened-iac`: Terraform + Ansible hardened, self-healing Minecraft/web server with a honeypot. Now `cjsy2001/hardened-iac`.
- 003 `malware-sandbox`: an isolated behavioural-analysis sandbox with JSON verdicts. **Benign samples only.** Now `cjsy2001/malware-sandbox`.
- 004 `zero-trust-audit`: an Azure misconfiguration and identity auditor with webhook alerts. Now `cjsy2001/zero-trust-audit`.

## Projects

Every project is scaffolded with `stf new-project`, has its own repo and plane, and is listed in `.stf/projects.json`
(D-016). The hub shows a card per entry; `stf register-project <owner/repo> --description "…"` adds one. Besides the four above:
- `ctf-writeups` (`cjsy2001/ctf-writeups`): a CTF learning path from picoCTF to HTB Starting Point to TryHackMe, with a writeup per challenge. **Flags redacted.**
- `llm-landing-lab` (`cjsy2001/llm-landing-lab`): a demo-to-production LLM app, an HR assistant built on the perceive-reason-remember-act architecture that grows from basic RAG to Agentic RAG, on Azure.
- `ai-engineer-path` (`cjsy2001/ai-engineer-path`): a learning path to AI engineering, from model foundations and a hand-written agent loop to RAG, agent systems, evals and LLM security.

Rules per concern live in `.claude/rules/` (factory, security, azure).
