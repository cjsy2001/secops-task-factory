import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { StfError } from "../src/errors.js";
import { renderHub } from "../src/hub.js";
import { newProject } from "../src/new-project.js";
import { PROJECTS_FILE, projectState, readProjects, registerProject, type RegisterOptions } from "../src/projects.js";
import { factory, tempRepo, write } from "./helpers.js";

const NOW = new Date("2026-12-23T10:00:00Z");
const entry = (over: Partial<RegisterOptions> = {}): RegisterOptions => ({
  repo: "octo/zero-trust-audit",
  description: "An Azure misconfiguration and identity auditor with webhook alerts.",
  now: NOW,
  ...over,
});

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof StfError) return e.code;
    throw e;
  }
  return "no error";
}

/** A factory repo with one spec, and a project scaffolded next to it under a name no other test uses. */
function factoryWithSibling() {
  const root = tempRepo();
  const f = factory(root);
  f.charterSpec({ slug: "demo", title: "Demo", summary: "a demo spec for the hub" });
  const name = `p-${basename(root)}`;
  const dir = join(dirname(root), name);
  newProject({ dir, name: "demo-project", description: "A project scaffolded next to the factory repo.", author: "Test Author", year: 2026 });
  return { root, f, name, dir };
}

describe("project registry", () => {
  it("adds a project, keeps the list sorted by name, and writes the same bytes when asked twice", () => {
    const root = tempRepo();
    expect(readProjects(root)).toEqual([]);
    const first = registerProject(root, entry());
    expect(first.action).toBe("added");
    expect(first.project).toEqual({ name: "zero-trust-audit", repo: "octo/zero-trust-audit", description: entry().description, added: "2026-12-23" });
    registerProject(root, entry({ repo: "octo/hardened-iac", description: "Terraform and Ansible for a hardened server." }));
    expect(readProjects(root).map((p) => p.name)).toEqual(["hardened-iac", "zero-trust-audit"]);
    const bytes = readFileSync(join(root, PROJECTS_FILE), "utf8");
    expect(bytes.endsWith("}\n")).toBe(true);
    registerProject(root, entry());
    expect(readFileSync(join(root, PROJECTS_FILE), "utf8")).toBe(bytes);
  });

  it("updates the entry for a repo it already lists, keeping the day it was added and its hub", () => {
    const root = tempRepo();
    registerProject(root, entry({ hub: "https://claude.ai/artifact/AbC123" }));
    const again = registerProject(root, entry({ repo: "Octo/Zero-Trust-Audit", description: "A reworded description of it.", now: new Date("2027-01-05T00:00:00Z") }));
    expect(again.action).toBe("updated");
    expect(readProjects(root)).toEqual([
      { name: "Zero-Trust-Audit", repo: "Octo/Zero-Trust-Audit", description: "A reworded description of it.", added: "2026-12-23", hub: "https://claude.ai/artifact/AbC123" },
    ]);
  });

  it("refuses a repo that isn't owner/name, a thin description, a secret, and a hub link that carries a share key", () => {
    const root = tempRepo();
    expect(code(() => registerProject(root, entry({ repo: "zero-trust-audit" })))).toBe("bad_repo");
    expect(code(() => registerProject(root, entry({ repo: "https://github.com/octo/zero-trust-audit" })))).toBe("bad_repo");
    expect(code(() => registerProject(root, entry({ description: "short" })))).toBe("description_too_short");
    expect(code(() => registerProject(root, entry({ description: "token ghp_" + "a".repeat(36) + " inside" })))).toBe("secret_detected");
    expect(code(() => registerProject(root, entry({ hub: "https://claude.ai/artifact/AbC123?sk=4lzd_byg0U" })))).toBe("bad_hub_url");
    expect(code(() => registerProject(root, entry({ hub: "https://example.com/artifact/AbC123" })))).toBe("bad_hub_url");
    expect(existsSync(join(root, PROJECTS_FILE))).toBe(false);
  });

  it("treats an unreadable registry as empty instead of failing the hub", () => {
    const root = tempRepo();
    write(root, PROJECTS_FILE, "{ not json");
    expect(readProjects(root)).toEqual([]);
    write(root, PROJECTS_FILE, JSON.stringify({ projects: "nope" }));
    expect(readProjects(root)).toEqual([]);
  });

  it("reads a project's phases, tasks, open questions and hub link from its checkout next to the factory repo", () => {
    const { root, name, dir } = factoryWithSibling();
    const p = registerProject(root, entry({ repo: `octo/${name}` })).project;
    expect(projectState(root, p)).toEqual({ specs: [{ seq: 1, slug: "demo-project", phase: "specify" }], tasksDone: 0, tasksTotal: 0, openQuestions: 0, hub: undefined });
    factory(dir).captureOpenQuestion({ seq: 1, question: "Which region should it deploy to?" });
    write(dir, ".stf/pages.json", JSON.stringify({ hub: "https://claude.ai/artifact/projhub" }));
    expect(projectState(root, p)).toMatchObject({ openQuestions: 1, hub: "https://claude.ai/artifact/projhub" });
    expect(projectState(root, { ...p, name: `${name}-missing` })).toBeNull();
  });
});

describe("hub projects section", () => {
  it("is absent when the repo has no registry", () => {
    const { f } = factoryWithSibling();
    const html = renderHub(f, {});
    expect(html).not.toContain('aria-label="Projects"');
    expect(html).not.toContain("{{PROJECTS}}");
    expect(html).not.toContain('<span class="l">projects</span>');
  });

  it("shows a card per project: its plane and hub from a checkout, links only without one", () => {
    const { root, f, name, dir } = factoryWithSibling();
    write(dir, ".stf/pages.json", JSON.stringify({ hub: "https://claude.ai/artifact/projhub" }));
    registerProject(root, entry({ repo: `octo/${name}`, description: "Checked out <next> to the factory." }));
    registerProject(root, entry({ repo: "octo/elsewhere", description: "Not checked out on this machine.", hub: "https://claude.ai/artifact/recorded" }));
    registerProject(root, entry({ repo: "octo/unpublished", description: "No checkout and no hub recorded." }));
    const html = renderHub(f, {});
    const section = html.split('aria-label="Projects"')[1]!.split("</section>")[0]!;
    expect(html).toContain('<span class="n">3</span><span class="l">projects</span>');
    expect(section).toContain("Checked out &lt;next&gt; to the factory.");
    expect(section).toContain("001 demo-project · <b>specify</b>");
    expect(section).toContain('href="https://claude.ai/artifact/projhub"');
    expect(section).toContain(`href="https://github.com/octo/${name}"`);
    expect(section).toContain("No checkout at <code>../elsewhere</code>");
    expect(section).toContain('href="https://claude.ai/artifact/recorded"');
    expect(section.split("octo/unpublished")[1]).toContain('<span class="nolink">not published yet</span>');
  });

  it("never expands placeholder-looking text from the registry or the plane", () => {
    const { root, f } = factoryWithSibling();
    registerProject(root, entry({ description: "Mentions {{DECISIONS}} and {{REPO}} literally." }));
    f.captureDecision({ title: "Keeps {{PROJECTS}} as text", statement: "s", rationale: "r" });
    const html = renderHub(f, {});
    expect(html).toContain("Mentions {{DECISIONS}} and {{REPO}} literally.");
    expect(html).toContain("Keeps {{PROJECTS}} as text");
    expect(html.split('aria-label="Projects"').length).toBe(2);
  });
});

describe("stf register-project", () => {
  // the built CLI: `make test` builds first, as CI does
  const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "cli.js");
  const run = (root: string, ...args: string[]) =>
    spawnSync(process.execPath, [cli, "register-project", ...args], { cwd: root, encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: root } });

  it("writes the registry of the repo it runs in, and exits 2 with usage when an argument is missing", () => {
    const root = tempRepo();
    const ok = run(root, "octo/zero-trust-audit", "--description", "An Azure misconfiguration and identity auditor.");
    expect(ok.stderr).toBe("");
    expect(JSON.parse(ok.stdout).action).toBe("added");
    expect(readProjects(root).map((p) => p.repo)).toEqual(["octo/zero-trust-audit"]);
    const bad = run(root, "octo/zero-trust-audit");
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("register-project <owner/repo>");
    const refused = run(root, "not-a-repo", "--description", "An Azure misconfiguration and identity auditor.");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("bad_repo");
  });
});
