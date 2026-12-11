// Tasks: their columns, their pets and the prompts their agents get. Pure: no Herdr.
import { rollPet } from "./pets/roll.js";
import { species } from "./pets/sprites.js";
import { hashOf } from "./ship.js";

export const COLUMNS = [
  { id: "nest", title: "Nest", hint: "new eggs", statuses: ["nest", "hatching"] },
  { id: "hatchery", title: "Hatchery", hint: "groomed, ready to sail", statuses: ["hatchery"] },
  { id: "sea", title: "At Sea", hint: "agents working", statuses: ["sea"] },
  { id: "harbor", title: "Harbor", hint: "PR ready for you", statuses: ["harbor"] },
  { id: "docked", title: "Docked", hint: "merged", statuses: ["docked"] },
];

export function parseTask(text) {
  try {
    const t = JSON.parse(text);
    return t && typeof t.id === "string" && typeof t.title === "string" ? t : null;
  } catch { return null; }
}

// mulberry32: the same task always rolls the same pet.
function seeded(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const STOP = new Set(("a an the and or for to of in on at by with from fix add make update remove use when is are be not into via " +
  "bug issue task todo please should can app session agent claude pr new our my we it this that").split(" "));

// A pet's name comes from what it works on: the groomer's pet_name if it gave one, else the first
// telling word of the title ("Fix flaky chat test" → "Flaky", "Stale session replay journeys" → "Stale").
export function petName(task) {
  if (task.pet_name) return task.pet_name;
  const w = (task.title ?? "").split(/[^A-Za-z0-9]+/).find((x) => x.length > 2 && !STOP.has(x.toLowerCase()) && !/^\d+$/.test(x)) ?? "Pip";
  return w[0].toUpperCase() + w.slice(1, 10).toLowerCase();
}

// pet_seed: a task adopted from a running agent keeps that agent's pet.
export function petFor(task) {
  const p = rollPet(seeded(hashOf(task.pet_seed || task.id)));
  return { ...p, name: petName(task), speciesName: species(p.species)?.name ?? p.species };
}

// A running agent's pet: rolled from its terminal's address, named after what it's doing.
export function agentPet(address, title) {
  const p = rollPet(seeded(hashOf(address)));
  return { ...p, name: petName({ title }), speciesName: species(p.species)?.name ?? p.species };
}

export const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "task";

// The groomer drafts first, then refines with me interactively: it only marks the egg ready when I say so.
export function groomPrompt(task, note = "") {
  return [
    `You are refining a task on my Menagerie board (an Obsidian Kanban board) together with me. Task id: ${task.id}. Read it with \`herd show ${task.id}\`.`,
    task.url ? `It came from ${task.url}; the body holds the message text. Read the Slack thread or link for extra context.` : "",
    "First, if it's a plain todo with no code involved (a meeting, an email, an errand), say so in one line, suggest I just mark it Done, and wait.",
    "Otherwise draft it, by searching (read-only) the repos under ~/Developer (including nested ones like ~/Developer/<org>/*):",
    "- project: the repo name; folder: its absolute path (the main checkout)",
    "- area: the code area (paths/packages) most likely involved",
    "- components: comma-separated components, files or modules",
    "- team: 1 for a focused change, 2-4 if it splits cleanly into parallel parts",
    "- brief: a concise implementation brief for the agent that will do it: goal, relevant files, approach, how to verify, open questions",
    "- pet_name: a short, memorable one-word name for the task's pet, a pun on the task if you can",
    `Save with: herd set ${task.id} project=… folder=… area=… components=a,b team=N pet_name=… then \`herd set ${task.id} brief=-\` with the brief on stdin.`,
    "Then show me a short summary of the brief and your open questions, and wait for me. I'll add links, resources and thoughts: read them (Slack threads, PRs, issues, web pages) and update the brief with herd set after each round. Keep replies short.",
    `Only when I say it's ready (or "ship it", "looks good"), run \`herd set ${task.id} status=hatchery\`. If I say it's done or not needed, run \`herd set ${task.id} status=docked\`.`,
    "Do not edit any code, create branches or start other agents.",
    note ? `\nMy instructions for this refinement (they take priority over the defaults above):\n${note}` : "",
  ].filter(Boolean).join("\n");
}

export function launchPrompt(task) {
  const team = Number(task.team) || 1;
  return [
    `Menagerie task ${task.id}: ${task.title}`,
    task.url ? `Source: ${task.url}` : "",
    task.body ? `\nOriginal request:\n${task.body}` : "",
    task.brief ? `\nBrief:\n${task.brief}` : "",
    task.area ? `\nArea: ${task.area}` : "",
    task.components?.length ? `Components: ${task.components.join(", ")}` : "",
    team > 1 ? `\nYou are the captain of a crew of ${team}: split the work into ${team} parallel parts and run sub-agents for them (hc run --bg, one per part), then integrate and verify.` : "",
    "\nYou are in a fresh git worktree on its own branch. Implement it, verify it, then open a PR (use the create-pr skill if available) and see its bot reviews and CI through.",
    `When the PR is ready for review, run: herd set ${task.id} status=harbor pr=<PR URL>`,
    `If you get stuck and need me, run: herd set ${task.id} note="<what you need>" and ask me here.`,
  ].filter(Boolean).join("\n");
}
