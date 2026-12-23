import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { StfError } from "./errors.js";
import { findSecret } from "./factory.js";
import { readPages } from "./pages.js";

/**
 * The project registry (D-016): .stf/projects.json in the factory repo lists the project repos made with
 * `stf new-project`, so the factory's hub can link to each one. It is a committed file like .stf/pages.json, not a
 * plane record: only the factory repo has one, and a repo without it gets no Projects section. Each project keeps
 * its own plane and pages; this module reads a project's committed files from a checkout next to the factory repo
 * and never writes there.
 */
export interface Project {
  /** The repo's name, which is also the directory a sibling checkout is looked for under. */
  name: string;
  /** GitHub owner/name. */
  repo: string;
  description: string;
  /** The day it was registered, YYYY-MM-DD. */
  added: string;
  /** The project's hub page, for when there is no checkout to read its .stf/pages.json from. */
  hub?: string;
}

export const PROJECTS_FILE = join(".stf", "projects.json");

const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]+$/;
// an artifact link as .stf/pages.json records it: no query, so the ?sk= share key can't be committed
const HUB_URL = /^https:\/\/claude\.ai\/artifact\/[A-Za-z0-9_-]+$/;

/** Registered projects by name. A missing or unreadable file is an empty list, as with .stf/pages.json. */
export function readProjects(root: string): Project[] {
  const p = join(root, PROJECTS_FILE);
  if (!existsSync(p)) return [];
  try {
    const list = (JSON.parse(readFileSync(p, "utf8")) as { projects?: Project[] }).projects;
    return Array.isArray(list) ? list.filter((x) => x && typeof x.name === "string" && typeof x.repo === "string") : [];
  } catch {
    return [];
  }
}

export interface RegisterOptions {
  repo: string;
  description: string;
  hub?: string;
  now?: Date;
}

/**
 * Add a project to the registry, or update the entry for the same repo (its `added` date is kept). The file is
 * written with sorted entries and a fixed key order, so registering the same thing twice changes nothing.
 */
export function registerProject(root: string, o: RegisterOptions): { file: string; action: "added" | "updated"; project: Project } {
  const repo = o.repo.trim();
  if (!REPO.test(repo)) throw new StfError("bad_repo", "repo must be a GitHub owner/name, e.g. cjsy2001/zero-trust-audit.");
  const description = o.description.trim();
  if (description.length < 10) throw new StfError("description_too_short", "description needs at least a sentence (≥10 chars).");
  const secret = findSecret(description, o.hub);
  if (secret) throw new StfError("secret_detected", `Refusing to write what looks like a ${secret} into ${PROJECTS_FILE}.`);
  if (o.hub !== undefined && !HUB_URL.test(o.hub))
    throw new StfError("bad_hub_url", "hub must be an artifact link without its ?sk= share key, e.g. https://claude.ai/artifact/AbC123.");

  const projects = readProjects(root);
  const at = projects.findIndex((p) => p.repo.toLowerCase() === repo.toLowerCase());
  const old = at >= 0 ? projects[at] : undefined;
  const hub = o.hub ?? old?.hub;
  const project: Project = {
    name: repo.split("/")[1]!,
    repo,
    description,
    added: old?.added ?? (o.now ?? new Date()).toISOString().slice(0, 10),
    ...(hub ? { hub } : {}),
  };
  if (at >= 0) projects[at] = project;
  else projects.push(project);
  projects.sort((a, b) => a.name.localeCompare(b.name) || a.repo.localeCompare(b.repo));

  const file = join(root, PROJECTS_FILE);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ projects }, null, 2) + "\n");
  return { file, action: old ? "updated" : "added", project };
}

export interface ProjectState {
  /** Specs that live in the project (moved ones belong elsewhere). */
  specs: { seq: number; slug: string; phase: string }[];
  tasksDone: number;
  tasksTotal: number;
  openQuestions: number;
  hub?: string;
}

function rows(file: string): Record<string, any>[] {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/**
 * What a project's own plane says, read from its checkout next to the factory repo (<factory>/../<name>).
 * Null when there is no such checkout or it has no plane: the card then shows links only.
 */
export function projectState(root: string, p: Project, siblings = dirname(root)): ProjectState | null {
  const dir = join(siblings, p.name);
  const exp = join(dir, ".stf", "export");
  if (!existsSync(join(exp, "specs.json"))) return null;
  const specs = rows(join(exp, "specs.json")).filter((s) => !s.moved);
  const live = new Set(specs.map((s) => s.seq));
  const tasks = rows(join(exp, "tasks.json")).filter((t) => live.has(t.seq));
  return {
    specs: specs.map((s) => ({ seq: Number(s.seq), slug: String(s.slug), phase: String(s.phase) })).sort((a, b) => a.seq - b.seq),
    tasksDone: tasks.filter((t) => t.status === "done").length,
    tasksTotal: tasks.length,
    openQuestions: rows(join(exp, "questions.json")).filter((q) => q.status === "open" && (q.seq == null || live.has(q.seq))).length,
    hub: readPages(dir).hub,
  };
}
