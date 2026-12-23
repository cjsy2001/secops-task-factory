# How stf works, and what it teaches about AI engineering

This guide explains what this repo is in AI terms, how its pieces work together to get a job done, which AI
engineering idea each piece stands for, and how to learn each idea. For installing and running stf, see
[using-stf.md](using-stf.md).

Code excerpts are quoted from `tools/stf-mcp/` and abridged. The session walkthrough in section 4 is
illustrative: the tool names and refusals are real, the feature and the outputs are made up.

---

## 1. What this repo is

It is not a model, not a harness and not an agent. It is the layer on top of all three: a **workflow and
guardrail system for a coding agent**. The usual names for this layer are *agent scaffolding*, *context
engineering* and a *control plane*.

| Layer | What it is | Here |
|---|---|---|
| Model | A neural network that predicts the next token. It has no memory, no tools and no sense of time. | Claude |
| Harness | The program that runs the model in a loop: send context, receive a tool call, run it, send the result back. It also manages the context window and permissions. | Claude Code |
| Agent | The model running inside the harness, pursuing a goal over many steps. | Claude in Claude Code |
| Scaffolding | Everything you add so the agent does the *right* work the *right* way: instructions, procedures, tools, state and checks. | **this repo (`stf`)** |

An agent on its own has three weaknesses that matter for long projects:

1. **It forgets.** Each session starts with an empty context window.
2. **It can claim things that are not true.** "Tests pass" is text, not proof.
3. **It drifts.** Over a long job it skips steps, reorders them or widens the scope.

stf answers each one with a mechanism rather than a request:

| Weakness | stf's answer |
|---|---|
| Forgets | A durable state store (the *plane*), a memory, and sealed handoffs between sessions |
| False claims | A task closes only with hashed evidence, and the hashes are re-checked every session |
| Drift | A lifecycle whose order the server enforces, and a review that must happen in a fresh session |

The rule behind all of it: **the model proposes, code decides.** Anything that must always be true is checked
by the server, not left to the prompt.

---

## 2. The big picture

```mermaid
flowchart TB
    user([You]) -->|prompt, /stf: commands| model

    subgraph harness["Claude Code: the harness, which runs the agent loop"]
        ctx["Context<br/>CLAUDE.md, .claude/rules,<br/>skill text, recall block"] --> model["Claude: the model"]
        hooks["Hooks<br/>SessionStart, PostToolUse"] -->|add text to| ctx
        model -->|file and shell tools| files
        model -->|stf_* tool calls| server
    end

    subgraph repo["This repo"]
        files["Content<br/>specs/NNN-slug/*.md<br/>projects/name/"]
        server["stf MCP server<br/>tools/stf-mcp/src<br/>enforces order, gate, evidence, seals"]
        plane[(".stf/export/*.json<br/>the plane, committed to git")]
        server <-->|in-memory SQLite,<br/>rebuilt from and written to| plane
        server -->|hashes and verifies| files
    end

    plane -->|recall at session start| hooks
```

Two kinds of truth are kept apart on purpose:

- **Content** (what the spec says, what the code does) lives in ordinary files. The agent edits them with
  ordinary file tools.
- **Status** (which phase a spec is in, which tasks are done, what was decided) lives in the plane. The agent
  can change it only through `stf_*` tools, and the server can refuse.

---

## 3. The pieces

| Piece | Where | What it does |
|---|---|---|
| Standing instructions | `CLAUDE.md`, `.claude/rules/*.md` | Loaded into context every session: where truth lives, the session protocol, the rules |
| Skills | `tools/stf-mcp/skills/*/SKILL.md` | Step-by-step procedures, loaded only when invoked (`/stf:implement` and so on) |
| MCP server | `tools/stf-mcp/src/server.ts`, `tools.ts` | Exposes the `stf_*` tools to the agent over stdio |
| Rules engine | `tools/stf-mcp/src/factory.ts`, `src/domain/` | One method per tool. Every rule and every refusal lives here |
| Store | `tools/stf-mcp/src/store.ts`, `src/db/schema.sql` | SQLite in memory, loaded from and exported to JSON |
| The plane | `.stf/export/*.json` | The durable record: specs, tasks, runs, decisions, memories, handoffs, hashes |
| Hooks | `tools/stf-mcp/hooks/hooks.json`, `scripts/` | Commands the harness runs on events, whether or not the model remembers |
| CLI | `tools/stf-mcp/src/cli.ts` | The same rules engine for humans and CI: `verify`, `plane-diff`, `pages`, `new-project`, `register-project` |
| Tests | `tools/stf-mcp/tests/` | Unit tests plus a contract test that pins the tool surface |
| Status pages | `src/dashboard.ts`, `hub.ts`, `spec-page.ts`, `projects.ts` | Read-only HTML views of the plane; the hub also lists the projects in `.stf/projects.json` |

### 3.1 Standing instructions

`CLAUDE.md` is read by the harness at the start of every session and placed in the model's context. It is short
on purpose: every line costs context in every session. Detail that applies to one concern goes in
`.claude/rules/`, and detail that applies to one procedure goes in a skill.

### 3.2 Skills

A skill is a Markdown file with a name, a description and a procedure. Only the name and description are in
context by default. The body is loaded when the skill is invoked. This is called *progressive disclosure*: the
agent carries a table of contents, not the whole manual.

From `skills/implement/SKILL.md`:

```markdown
## Phase 2: execute (strict phase order; within a phase, file order)

For each task:
1. `stf_get_task {seq, localId}`. Use its exact `title` as `expectTitle` from now on.
2. `stf_set_task_status {…, status: "in_progress"}`.
3. **TDD.** Write the failing test (or check) first, run it, and **see it fail**, recording the failure output.
4. `stf_capture_task_outcome {seq, localId, expectTitle, runKey, output, artefacts, testsCommand}`
```

A skill is a prompt, so the model can still deviate from it. That is why the important steps are also enforced
by the server.

### 3.3 The MCP server and its tools

The Model Context Protocol (MCP) is a standard way to give a model tools. A server lists its tools with a
name, a description and an input schema. The harness shows that list to the model, and the model answers with
a structured call instead of prose.

A tool definition, from `src/tools.ts`:

```ts
{
  name: "stf_advance_phase",
  description:
    "Mark the CURRENT lifecycle phase complete (specify→clarify→plan→tasks→analyze→done). The server hashes the " +
    "artefacts, enforces order, sets the session gate after tasks, and refuses analyze in the session that set " +
    "the gate or with health <80 / any High finding.",
  input: { seq, phase: z.enum(LIFECYCLE_PHASES), runKey, artefacts: z.array(z.string()), /* … */ },
  run: (f, a) => f.advancePhase(a),
}
```

Three things to notice:

- **The description is a prompt.** The model decides when and how to call the tool from this text alone.
- **The schema is a contract.** A call that does not match is rejected before any code runs.
- **The tool holds no logic.** It forwards to one `Factory` method, so the CLI and the tests exercise the same
  rules.

Registration, from `src/server.ts`. A refusal is returned to the model as a normal tool result marked as an
error, so the model can read it and correct itself:

```ts
try {
  const result = tool.run(get(), args ?? {});
  return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
} catch (err) {
  const body = err instanceof StfError
    ? { error: err.code, message: err.message, detail: err.detail }
    : { error: "internal", message: String(err) };
  return { isError: true, content: [{ type: "text", text: JSON.stringify(body, null, 2) }] };
}
```

### 3.4 The rules engine

Every refusal is an `StfError` with a stable code and a message that says what to do instead. Writing error
messages for a model is a skill of its own: the message is the model's only clue to recover.

Closing a task, from `src/factory.ts`:

```ts
this.checkTitle(t, a.expectTitle);          // wrong-row guard
this.requireOpenRun(a.runKey, a.seq);       // every write belongs to a run
if (a.output.trim().length < 20)
  throw new StfError("output_too_thin", "output must say what was done and how it was verified (≥20 chars).");
if (!a.artefacts.length)
  throw new StfError("no_artefacts", "done needs at least one artefact path (the files this task produced or changed).");
const hashed = rels.map((rel) => {
  const h = hashFile(this.root, rel);
  if (!h) throw new StfError("missing_artefact", `${rel} does not exist on disk; cannot record it as evidence.`);
  return { rel, ...h };
});
```

The model cannot mark a task done by saying so. It has to name files that exist, and the server records their
sha256. Later, `stf_verify` re-checks each one:

| Result | Meaning |
|---|---|
| `verified` | The file still has the recorded hash |
| `superseded` | The file changed later, but the recorded content is in git history |
| `absent` | The evidence is gone. The task is flipped to blocked |

### 3.5 The plane

The server keeps state in SQLite in memory and writes it out as JSON under `.stf/export/`. Those files are
committed with the work they describe, which gives three things for free: git history is the audit log, a pull
request shows the status change next to the code change, and nothing needs hosting.

### 3.6 Memory and recall

The model starts each session knowing nothing about the last one. Two mechanisms put knowledge back:

- **Recall.** The SessionStart hook runs `stf recall`, which prints open questions, spec phases and any pending
  handoff. The harness adds that output to the context before the first prompt.
- **Memory.** `stf_memory_store` saves a lesson, decision or constraint with tags. `stf_memory_retrieve` finds
  it later by query.

Retrieval here is by tags and text, with no embeddings. That is a deliberate choice for a small, single-repo
store. Vector retrieval (RAG) is the next step up and is not covered by this repo.

### 3.7 Handoffs and the session gate

A context window is finite, and a long job outlives it. A handoff is the next session's prompt, written by the
current session and stored in the plane with its sha256.

From `src/factory.ts`:

```ts
if (sha256(h.prompt) !== h.prompt_sha256)
  throw new StfError("tampered", `${h.local_id}'s prompt no longer matches its sha256. Do not act on it; …`);
if (h.fresh_session && h.emitted_session === this.sessionId)
  throw new StfError("fresh_session_required", `${h.local_id} must be picked up in a NEW session.`);
```

The session gate applies the same idea to review. The analyze pass is refused in the session that wrote the
tasks. A reviewer that shares the author's context shares the author's blind spots, so the review is forced
into a session that starts clean. A handoff's `## Position` claims are also re-probed before anyone acts on
them.

### 3.8 Hooks

A hook is a command the harness runs on an event. The model does not choose to run it and cannot skip it.

From `hooks/hooks.json`:

```json
"SessionStart": [{ "hooks": [{ "type": "command", "command": "node \"${CLAUDE_PLUGIN_ROOT}/scripts/run.mjs\" recall" }] }],
"PostToolUse":  [{ "matcher": "Edit|Write|MultiEdit",
                   "hooks": [{ "type": "command", "command": "node \"${CLAUDE_PLUGIN_ROOT}/scripts/tasks-md-reminder.mjs\"" }] }]
```

The second one fires after any file edit. If the edited file is a `tasks.md`, it tells the agent to re-import
it, so the file and the plane cannot drift apart. Both hooks fail soft: a broken hook must never block a
session.

### 3.9 Model tiers and subagents

Every task carries `{tier/effort}`. A hard design task goes to a stronger model, a mechanical one to a cheaper
one. When the agent dispatches a subagent, the subagent's report is treated as a claim: the dispatcher re-runs
the tests itself before capturing the outcome.

### 3.10 Tests

`tests/contract.test.ts` asserts the exact list of tool names. A tool that is added, renamed or removed
without updating the test fails the build. That is why the docs never count tools in prose: the test is the
authority.

---

## 4. One job, end to end

An illustrative run: add a small feature, `log-triage`, to a project.

**Session 1: specify to tasks**

```text
You    /stf:spec-lifecycle specify "a CLI that groups auth failures from a log file by source IP"

Agent  stf_charter_spec {slug: "log-triage", title: …, summary: …}        → seq 5, specs/005-log-triage/ created
       stf_start_run {seq: 5, kind: "lifecycle"}                           → runKey R-…
       (writes specs/005-log-triage/spec.md)
       stf_advance_phase {seq: 5, phase: "specify", runKey, artefacts: ["spec.md"]}    → ok, hash recorded
       (asks you the open questions, records answers, updates spec.md)
       stf_advance_phase {seq: 5, phase: "clarify", …}                     → ok
       (writes plan.md and research.md)
       stf_advance_phase {seq: 5, phase: "plan", …}                        → ok
       (writes tasks.md, each task with a {tier/effort} suffix)
       stf_import_tasks {seq: 5}
       stf_advance_phase {seq: 5, phase: "tasks", …}                       → ok, session gate set
       stf_handoff_emit {…}                                                 → sealed prompt for the next session
```

If the agent tries to keep going:

```text
Agent  stf_advance_phase {seq: 5, phase: "analyze", …}
Server session_gate: "analyze must run in a FRESH session — this session wrote the tasks. Hand off
       (stf_handoff_emit) and resume in a new session."
```

**Session 2: analyze (fresh session)**

```text
Hook   recall block: "pending handoff for spec 005"
Agent  stf_handoff_pickup {seq: 5}          → the prompt, byte-identical; sha256 checked
       (re-probes the Position claims, runs the read-only analysis, writes analysis/report.md)
       stf_advance_phase {seq: 5, phase: "analyze", healthScore: 92, highFindings: 0, reportPath: …}   → phase: done
```

**Session 3: implement**

```text
You    /stf:implement 5
Agent  stf_verify {seq: 5}                  → clean
       stf_next_task {seq: 5}               → T001 "Parse auth-failure lines" {sonnet/medium}
       stf_set_task_status {…, status: "in_progress"}
       (writes the failing test, runs it, sees it fail; implements; sees it pass)
       stf_capture_task_outcome {seq: 5, localId: "T001", expectTitle: "Parse auth-failure lines", runKey,
                                 output: "added parser; pytest tests/test_parse.py: 1 failed → 4 passed",
                                 artefacts: ["src/parse.py", "tests/test_parse.py"]}     → done, hashes recorded
       … next task …
       git commit
       stf_checkpoint {seq: 5, runKey, phase: "Phase 1: parsing", commitSha: "<real sha>", …}
       stf_complete_run {…}
       stf_handoff_emit {…}
```

What the server would have refused along the way:

| Attempt | Refusal code |
|---|---|
| Mark T001 done with `stf_set_task_status` | `use_capture_outcome` |
| Capture an outcome naming a file that does not exist | `missing_artefact` |
| Capture with a title that does not match the task | wrong-row guard |
| Checkpoint with a sha that is not in the repo | `unknown_commit` |
| Store a memory containing something shaped like a key | `secret_detected` |

---

## 5. Concept map: what each piece teaches

| Piece | AI engineering concept | The question it answers |
|---|---|---|
| `CLAUDE.md`, `.claude/rules/` | System prompts, context engineering | What should the model always know? |
| Skills | Prompt engineering, progressive disclosure | How do I give a long procedure without filling the context? |
| `stf_*` tools | Tool use (function calling) | How does a model act instead of only talking? |
| MCP server | Model Context Protocol | How do I package tools so that any harness can use them? |
| Tool descriptions and error messages | Agent-computer interface design | How do I write for a model as the reader? |
| Refusals in `factory.ts` | Guardrails, deterministic validation | What must be true whatever the model says? |
| The plane | Agent state, persistence | Where does the agent's knowledge live between sessions? |
| Memory, recall block | Agent memory, retrieval | Which facts go back into a limited context, and when? |
| Handoffs | Context-window management, long-horizon tasks | How does work continue past one context? |
| Session gate | Independent review, anchoring | Why should the reviewer not be the author? |
| Hooks | Harness extension, event-driven automation | What must happen even if the model forgets? |
| Tiers, subagents | Model routing, multi-agent delegation | Which model for which task, and how far do I trust its report? |
| Evidence hashes, `stf_verify` | Verification, evals, hallucination control | How do I measure what was done, not what was said? |
| `contract.test.ts` | Testing an AI tool surface | How do I keep the model-facing contract stable? |
| Secret patterns | AI security, data-leak prevention | What must never enter a prompt or a committed store? |

What this repo does **not** teach:

- how models work inside: transformers, training, fine-tuning, alignment;
- vector retrieval and RAG;
- building and serving a user-facing LLM application;
- evaluating model output quality at scale.

`dive-into-llms` covers the first. `llm-landing-lab` covers RAG and the application side.

---

## 6. How to learn each concept

Work in this order. Each step has something to read, something to read *in this repo*, and something to build.
Building is the part that counts.

### Step 1: the agent loop and tool use

A harness is this loop. Written out as pseudocode:

```text
messages = [user_prompt]
loop:
    reply = model(system_prompt, tools, messages)
    append reply to messages
    if reply has no tool calls: stop
    for each tool call in reply:
        result = run_tool(call.name, call.input)       # your code runs here, not the model's
        append result to messages
```

- **Read:** the tool-use guide in your model provider's API docs.
- **Build:** a script with one tool (for example `read_file`) and this loop, using the provider's SDK. Then add
  a second tool and watch the model choose between them.
- **You understand it when:** you can explain why the model never runs a tool itself.

### Step 2: MCP

- **Read:** the introduction and the "tools" section of the specification at <https://modelcontextprotocol.io>.
- **In this repo:** `src/server.ts` (36 lines), then the first tool definitions in `src/tools.ts`.
- **Build:** an MCP server with two tools, one read-only and one that writes. Connect it to Claude Code.
- **You understand it when:** you can change a tool's description and predict how the model's behaviour changes.

### Step 3: context engineering

- **Read:** Anthropic's "Building effective agents"
  (<https://www.anthropic.com/engineering/building-effective-agents>), and the Claude Code documentation on
  memory files, skills and hooks.
- **In this repo:** `CLAUDE.md`, then `skills/implement/SKILL.md`, then `hooks/hooks.json`.
- **Build:** one skill for a procedure you repeat, and one hook that adds a reminder after a tool call.
- **You understand it when:** you can say, for any instruction, whether it belongs in the standing file, a
  skill, a hook or server code.

### Step 4: guardrails and verification

- **In this repo:** search `src/factory.ts` for `StfError` and read ten refusals. Then read
  `tests/factory.test.ts` for the same rules as tests.
- **Build:** add one rule to your own MCP server that refuses a bad call with a message that tells the model
  what to do instead. Write the test first.
- **You understand it when:** you stop writing "never do X" in prompts for things code can check.

### Step 5: state, memory and handoffs

- **In this repo:** open `.stf/export/tasks.json` and `handoffs.json`. Run `make verify`. Read
  `skills/handoff/SKILL.md`.
- **Build:** give your server a JSON-backed store, and a SessionStart hook that prints a summary of it.
- **You understand it when:** you can end a session half-way through a job and have a new session finish it
  with no help from you.

### Step 6: evals

- **Read:** your model provider's guide to building evaluations.
- **In this repo:** `tests/contract.test.ts` for the contract idea. Note that stf checks *that evidence exists*,
  not *that the output is good*. Judging quality is the part an eval adds.
- **Build:** ten input cases for one of your tools or prompts, each with a pass condition, and a script that
  runs them and prints a score.
- **You understand it when:** you change a prompt and look at the score before you look at the output.

### Step 7: what lies outside this repo

- **Model internals:** `dive-into-llms`, starting with fine-tuning and deployment (chapter 1) and prompting and
  chain-of-thought (chapter 2).
- **RAG and applications:** `llm-landing-lab`.

---

## 7. Glossary

| Term | Meaning |
|---|---|
| Agent | A model that runs in a loop, calling tools until a goal is met |
| Artefact | A file a phase or task produced, recorded with its sha256 |
| Context window | The text the model can see in one call. Everything it "knows" in a session is in here |
| Context engineering | Deciding what goes into the context window, when, and in what form |
| Guardrail | A check outside the model that blocks an unwanted action |
| Handoff | A sealed prompt that starts the next session where this one stopped |
| Harness | The program that runs the agent loop and its tools |
| Hook | A command the harness runs on an event, independent of the model |
| MCP | Model Context Protocol, a standard for exposing tools and data to a model |
| Plane | stf's durable state: `.stf/export/*.json`, read and written only through the server |
| Run | One working session against one spec. Every write belongs to an open run |
| Scaffolding | The instructions, tools, state and checks built around an agent |
| Session gate | The rule that analyze must run in a different session from the one that wrote the tasks |
| Skill | A named procedure in Markdown, loaded into context when invoked |
| Tool use | The model returning a structured call for the harness to execute |
