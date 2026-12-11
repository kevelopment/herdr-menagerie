// Menagerie: a Kanban of tasks where each task is an egg that hatches into a pet and sails off as
// a ship (captain + crew = the space's agents) until its PR is back in harbor.
// props.view: "board" (the full-page layout `menagerie`), "sidebar" (menagerie-main's sidebar, the
// fleet) or "dock" (the sidebar's bottom: the pipeline, quick add and the next actions). Every space with live agents is a ship and every
// agent a pet in its crew: a task's space has the task's pet as captain; others can be adopted.
// Tasks live in the Obsidian vault ~/2ndbrain (board.md + tasks/<id>.md), written by the `herd` CLI
// (bin/herd), which agents and Slack sync use too; this mod watches the vault.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import {
  nextCommand, theme, appHome, home, readTextFile, writeTextFile, watchFolder, run, notify, hc, exec,
  agents, spaces, terminals, props, checking, setBadge, playSound, shared, setShared, focused, openOverlay,
  layout, layoutOptions, window, closeOverlay,
} from "herdr";
import { makeStore, spriteKey, framesOf, EGG, SPRITE_DIR } from "./pets/store.js";
import { petImage, poseOf } from "./pets/sprite-view.js";
import { rarity } from "./pets/sprites.js";
import { usePetStyle } from "./pets/roll.js";
import { shipKey, shipSvg, wavesSvg } from "./ship.js";
import { COLUMNS, petFor, agentPet, slug, groomPrompt, launchPrompt } from "./tasks.js";

const BOARD = "menagerie";
const isClaude = (a) => a.app === "claude-code" || a.program?.key === "claude" || /^claude/.test(a.agent ?? "");
const HERD = () => `${appHome()}/mods/menagerie/bin/herd`;
const VAULT = () => `${home()}/2ndbrain`; // board.md (an Obsidian Kanban board) + tasks/<id>.md, kept by herd
const SHIP_DIR = "data/menagerie/ships";
const LOG = () => `${home()}/.local/share/menagerie/logbook.json`; // PR url -> what a pet opened, and its state
const NAMES = () => `${home()}/.local/share/menagerie/names.json`; // agent address -> pet name you gave it
const ICON = { "＋": "plus", "▶": "play", "→": "arrow-right", "↗": "external", "⟳": "refresh", "⤢": "expand", "↩": "back", "🪄": "sparkles", "👁": "eye", "💬": "chat", "✓": "check" };
const URGENCY = { harbor: 0, sea: 1, hatchery: 2, hatching: 3, nest: 4, docked: 5 };
const ago = (iso) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};

// The sidebar's rail: it goes by width, as dragging the edge narrows it too.
const findNode = (n, id) => (!n ? null : n.id === id ? n : (n.children ?? []).reduce((f, c) => f ?? findNode(c, id), null));
const narrow = () => (findNode(layout(), "sidebar")?.size?.px ?? Infinity) < 160;
// ⌘B: to the rail (on macOS wide enough for the window buttons) and back; a hidden sidebar comes back.
const toggleSidebar = () => {
  const n = findNode(layout(), "sidebar");
  if (!n) return;
  if (n.hidden) { run("layout.show", { id: "sidebar" }); if (narrow()) expandSidebar(); return; }
  if (narrow()) return expandSidebar();
  setShared("sidebar.width", n.size?.px ?? 268);
  setShared("sidebar.collapsed", true);
  run("layout.resize", { id: "sidebar", px: window()?.platform === "macos" ? 76 : 44 });
};
const expandSidebar = () => { setShared("sidebar.collapsed", false); run("layout.resize", { id: "sidebar", px: shared("sidebar.width") ?? 268 }); };

// names.json is shared by every Menagerie view: read it fresh, and write against what was read
// (writeTextFile refuses a stale snapshot), retrying if another view wrote in between.
const readNames = async () => { try { return JSON.parse(await readTextFile(NAMES()) ?? "{}") ?? {}; } catch { return {}; } };
const saveName = async (key, name) => {
  for (let i = 0; ; i++) {
    const old = await readTextFile(NAMES());
    let names = {}; try { names = JSON.parse(old ?? "{}") ?? {}; } catch { /* rewrite a broken file */ }
    if (name) names[key] = name; else delete names[key];
    try { await writeTextFile(NAMES(), JSON.stringify(names, null, 2), old); return names; }
    catch (e) { if (i >= 4) throw e; }
  }
};

export default class Menagerie extends View {
  init(p, cx) {
    const v = (props() ?? p)?.view;
    this.view = ["dock", "sidebar", "panel", "egg"].includes(v) ? v : "board"; // egg: the New egg dialog
    this.tasks = [];
    this.seen = null; // id -> status at the last load (null before the first)
    this.pr = {}; // id -> { state, ci, review, draft }
    this.busy = {}; // id -> what's running for it
    this.open = null; // the card shown with its details
    this.confirm = null; // "<action>:<id>" waiting for a second click
    this.ready = new Set();
    this.names = {};
    this.log = {};
    this.panelTab = "board";
    this.renaming = null; // { key, input } while a pet name is being edited
    this.briefing = null; // { id, input } while you write the groomer extra instructions
    this.egg = null; // the New egg card's fields while it's open
    this.store = makeStore({ root: appHome(), read: readTextFile, write: writeTextFile });
    this.input = InputState.new({ placeholder: this.view === "board" ? "Lay an egg: what needs doing? (Enter)" : "Lay an egg… (Enter)" });
    this.input.on("submit", (_e, cx) => this.add(cx));
    // The New egg dialog: just the card (and the groomer instructions after Lay & refine).
    if (this.view === "egg") {
      this.openEgg(props()?.title ?? "");
      if (!checking()) cx.spawn(async (cx) => { await this.load(cx); });
      return;
    }
    if (checking()) return;
    if (this.view !== "board" && shared("layout") !== BOARD && shared("menagerie.home") !== shared("layout")) setShared("menagerie.home", shared("layout"));
    cx.spawn(async (cx) => {
      this.names = await readNames();
      await this.load(cx);
      this.pollPrs(cx);
      for (;;) {
        try { await watchFolder(VAULT()); } catch { return; } // the 30 s timer below keeps it fresh
        await this.load(cx);
      }
    });
    cx.spawn(async (cx) => {
      for (;;) {
        try { await watchFolder(`${VAULT()}/tasks`); } catch { return; }
        await this.load(cx);
      }
    });
    // keys.json "menagerie.toggle": menagerie-main's copies open the board, the board's goes back.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        // "egg": the New egg card, on the board when it's shown, else in the dock.
        if (c === "egg" && (this.view === "board" ? shared("layout") === BOARD : this.view === "dock" && shared("layout") !== BOARD)) this.newEgg();
        if (c === "toggle") run("layout.switch", { name: this.view === "board" ? (shared("menagerie.home") || "main") : BOARD });
        // Window-wide keys (keys.json): the dock's copy, one per window.
        if (this.view !== "dock") continue;
        if (c === "sidebar") toggleSidebar();
        const f = focused();
        if (c === "close-pane" && f?.pane) this.closePane(f.pane);
        // ⌘⇧B: the Board in the right panel (the stock tab bar has buttons only for Files and Changes).
        if (c === "panel") {
          const root = layout(), panel = findNode(root, "panel");
          if (!panel) continue;
          if (!panel.hidden && findNode(root, "panel-body")?.active === "todos") run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: "todos" }); run("layout.show", { id: "panel" }); }
        }
      }
    });
    cx.timer.every(30000, (cx) => { this.load(cx); });
    // Pictures are written here, never from render (state set while rendering doesn't stick), then
    // a few redraws, as images load after the render that first shows them.
    cx.timer.every(1000, (cx) => {
      this.writeWanted(cx);
      this.tick = (this.tick ?? 0) + 1;
      if (this.view === "dock") this.trackRecent();
      if (this.fresh > 0) { this.fresh--; cx.notify(); }
      else if (agents().some((a) => a.status === "working")) cx.notify(); // working pets' next frame
    });
    cx.timer.every(120000, (cx) => { this.pollPrs(cx); this.logbook(cx); });
    if (this.view === "dock") { cx.timer.every(5000, (cx) => this.refreshInfo(cx)); this.refreshInfo(cx); }
    cx.timer.after(5000, (cx) => this.logbook(cx));
    cx.timer.every(15 * 60000, (cx) => this.syncSlack(cx));
    this.syncSlack(cx);
  }

  // ---- data -----------------------------------------------------------------------------------

  async load(cx) {
    this.names = await readNames(); // other views (sidebar, board, panel) rename too
    const r = await this.herd(["json"]);
    if (r.code) return; // keep what we have; the next change or the 30 s timer retries
    let list; try { list = JSON.parse(r.stdout); } catch { return; }
    const tasks = list.filter((t) => t && typeof t.id === "string" && typeof t.title === "string")
      .sort((a, b) => (b.updated ?? "").localeCompare(a.updated ?? ""));
    this.transitions(tasks, cx);
    this.tasks = tasks;
    // Dragged to "Needs Refinement" in Obsidian: no groomer yet, so summon one (the dock's copy).
    if (this.view === "dock") for (const t of tasks) if (t.status === "hatching" && !t.groomer && !this.busy[t.id]) this.groom(t, cx);
    try { this.log = JSON.parse(await readTextFile(LOG())) ?? {}; } catch { /* none yet */ }
    const harbor = tasks.filter((t) => t.status === "harbor").length;
    setBadge(harbor ? String(harbor) : null);
    cx.notify();
  }

  // Status changes since the last load: the toast and the clean-up that go with them.
  transitions(tasks, cx) {
    const before = this.seen;
    this.seen = Object.fromEntries(tasks.map((t) => [t.id, t.status]));
    if (!before) return;
    for (const t of tasks) {
      const was = before[t.id];
      if (!was || was === t.status) continue;
      const pet = petFor(t);
      if (t.status === "hatchery" && t.groomer) {
        hc(["kill", t.groomer]).catch(() => null);
        this.herd(["set", t.id, "groomer="]); // so a card dragged back to Needs Refinement is groomed again
        notify({ title: `🐣 ${pet.name} hatched`, body: t.title, level: "info", timeout: 6000 });
      } else if (t.status === "harbor") {
        playSound("done");
        const sp = this.spaceOf(t);
        notify({ title: `⚓ ${pet.name} is back in harbor`, body: `${t.title}\nPR ready for review`, level: "success",
          action: sp ? { name: "space.select", args: { id: sp.id } } : undefined });
        this.pollPrs(cx);
      } else if (t.status === "docked" && was !== "harbor" && was !== "sea") {
        if (t.groomer) { hc(["kill", t.groomer]).catch(() => null); this.herd(["set", t.id, "groomer="]); }
      } else if (t.status === "docked" && was === "harbor") {
        notify({ title: `🏝️ ${pet.name} docked`, body: `${t.title} (${t.pr_state ?? "merged"})`, level: "success", timeout: 6000 });
      }
    }
  }

  herd(args) { return exec(HERD(), args).catch((e) => ({ code: 1, stdout: "", stderr: String(e) })); }

  pollPrs(cx) {
    const list = this.tasks.filter((t) => t.pr && (t.status === "harbor" || t.status === "sea"));
    // Adopted tasks have no agent told to report: their branch's open, non-draft PR moves them to harbor.
    const adopted = this.tasks.filter((t) => t.adopted === "yes" && t.status === "sea" && !t.pr);
    if ((!list.length && !adopted.length) || checking()) return;
    cx.spawn(async (cx) => {
      for (const t of adopted) {
        const cwd = this.spaceOf(t)?.folder || t.worktree;
        if (!cwd) continue;
        const r = await exec("gh", ["pr", "view", "--json", "url,state,isDraft"], { cwd, timeout: 30000 }).catch(() => null);
        let j; try { j = r && !r.code ? JSON.parse(r.stdout) : null; } catch { j = null; }
        if (j?.state === "OPEN" && !j.isDraft) await this.herd(["set", t.id, "status=harbor", `pr=${j.url}`]);
      }
      for (const t of list) {
        const r = await exec("gh", ["pr", "view", t.pr, "--json", "state,reviewDecision,statusCheckRollup,isDraft"], { timeout: 30000 }).catch(() => null);
        if (!r || r.code) continue;
        let j; try { j = JSON.parse(r.stdout); } catch { continue; }
        const c = (j.statusCheckRollup ?? []).map((x) => String(x.conclusion || x.state || x.status || "").toUpperCase());
        const ci = c.some((x) => ["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(x)) ? "fail"
          : c.every((x) => ["SUCCESS", "SKIPPED", "NEUTRAL"].includes(x)) ? "pass" : "pending";
        this.pr[t.id] = { state: j.state, ci, review: j.reviewDecision, draft: j.isDraft };
        if (j.state === "MERGED" || j.state === "CLOSED") await this.herd(["set", t.id, "status=docked", `pr_state=${j.state.toLowerCase()}`]);
      }
      cx.notify();
    });
  }

  // The logbook: every PR a pet opened. Found from tasks' pr= and from each ship's branch (gh pr
  // view in its folder), kept after the space is gone; open ones are re-checked. One copy of the
  // mod does it per round (shared menagerie.logbook.at).
  logbook(cx) {
    if (checking() || Date.now() - (shared("menagerie.logbook.at") ?? 0) < 100000) return;
    setShared("menagerie.logbook.at", Date.now());
    cx.spawn(async (cx) => {
      let log; try { log = JSON.parse(await readTextFile(LOG())) ?? {}; } catch { log = {}; }
      const F = "url,title,number,state,isDraft,reviewDecision,statusCheckRollup,headRefName";
      const gh = async (args, cwd) => {
        const r = await exec("gh", ["pr", "view", ...args, "--json", F], { cwd, timeout: 30000 }).catch(() => null);
        try { return r && !r.code ? JSON.parse(r.stdout) : null; } catch { return null; }
      };
      const put = (j, who) => {
        if (!j?.url) return;
        const c = (j.statusCheckRollup ?? []).map((x) => String(x.conclusion || x.state || x.status || "").toUpperCase());
        const ci = !c.length ? null : c.some((x) => ["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(x)) ? "fail"
          : c.every((x) => ["SUCCESS", "SKIPPED", "NEUTRAL"].includes(x)) ? "pass" : "pending";
        const repo = j.url.split("/").slice(3, 5).join("/");
        log[j.url] = { ...(log[j.url] ?? { at: new Date().toISOString() }), ...(who ?? {}), url: j.url, title: j.title, number: j.number, repo,
          branch: j.headRefName, state: j.state, draft: j.isDraft, review: j.reviewDecision || null, ci, checked: new Date().toISOString() };
      };
      for (const t of this.tasks.filter((t) => t.pr && !log[t.pr])) {
        put(await gh([t.pr]), { pet: petFor(t).name, seed: t.pet_seed || t.id, task: t.id });
      }
      for (const ship of this.fleet()) {
        const cwd = ship.space.folder;
        if (!cwd) continue;
        const j = await gh([], cwd);
        if (!j?.url || log[j.url]?.task) continue;
        const cap = ship.crew[0];
        put(j, log[j.url] ? null : ship.task ? { pet: petFor(ship.task).name, seed: ship.task.pet_seed || ship.task.id, task: ship.task.id }
          : { pet: cap.pet.name, seed: cap.address, title_of: cap.title });
      }
      for (const e of Object.values(log)) {
        if (e.state === "OPEN" && Date.now() - Date.parse(e.checked ?? 0) > 90000) put(await gh([e.url]));
      }
      await writeTextFile(LOG(), JSON.stringify(log, null, 2)).catch(() => null);
      this.log = log;
      cx.notify();
    });
  }

  // ---- window-wide chores (dock copy only) -----------------------------------------------------

  // Every 5 s, one run at a time: each Claude agent's running subagents (bin/crew.py) for the
  // fleet's crew, shared as "menagerie.crew" {terminal: [{id, desc, type, model, at}]}.
  refreshInfo(cx) {
    if (checking() || (this.infoBusy && Date.now() - this.infoBusy < 60000)) return;
    const had = shared("menagerie.crew") ?? {};
    const claude = [...agents(), ...terminals().filter((t) => t.state === "live")].filter(isClaude);
    if (!claude.length) { if (Object.keys(had).length) setShared("menagerie.crew", {}); return; }
    this.infoBusy = Date.now();
    cx.spawn(async () => {
      try {
        const r = await exec("python3", ["-I", `${appHome()}/mods/menagerie/bin/crew.py`], { timeout: 20000 }).catch(() => null);
        if (!r || r.code) return; // keep the last answer; the next run retries
        let crew; try { crew = JSON.parse(r.stdout || "{}"); } catch { return; }
        if (JSON.stringify(crew) !== JSON.stringify(had)) setShared("menagerie.crew", crew);
      } finally { this.infoBusy = 0; }
    });
  }

  // Most recently focused agents first (⌘K, menagerie-search, orders by it).
  trackRecent() {
    const all = agents(), now = all.find((a) => a.focused)?.address;
    const live = new Set(all.map((a) => a.address));
    const was = shared("menagerie.recent") ?? [];
    const next = [...(now ? [now] : []), ...was.filter((x) => x !== now && live.has(x))];
    if (JSON.stringify(next) !== JSON.stringify(was)) setShared("menagerie.recent", next);
  }

  // ⌘⇧X: close the pane, asking first (Herdr's confirm) when it ends a working agent.
  closePane(pane) {
    const close = { name: "pane.close", args: { pane } };
    const a = agents().find((x) => x.pane === pane && x.status === "working");
    if (!a) return run(close.name, close.args);
    openOverlay({ mod: "confirm", kind: "dialog", width: 380, height: 150,
      props: { title: "Close pane?", detail: `${a.tab_name && !/^\d+$/.test(a.tab_name) ? a.tab_name : a.title} is still working; closing ends it.`, command: close } });
  }

  // :herd: reactions in Slack → eggs (bin/herd-slack-sync, a headless Haiku run; it locks itself).
  syncSlack(cx) {
    if (this.syncing || checking()) return;
    this.syncing = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec(`${appHome()}/mods/menagerie/bin/herd-slack-sync`, [], { timeout: 300000 }).catch((e) => ({ code: 1, stdout: "", stderr: String(e) }));
      this.syncing = false;
      this.synced = r.code ? `sync failed` : (r.stdout.trim().split("\n").pop() || "synced");
      if (r.code) console.error(`menagerie: slack sync: ${r.stderr}`);
      await this.load(cx);
    });
  }

  spaceOf(t) {
    const all = spaces();
    return all.find((s) => t.space_name && s.name === t.space_name) ?? all.find((s) => t.worktree && s.folder === t.worktree) ?? null;
  }

  // Ships: every space with live agents. crew[0] is the captain (a task's "captain" tab first);
  // sub-agents an agent started join its crew. A task's ship has the task's pet as captain.
  fleet() {
    const th = theme();
    const ags = agents();
    const terms = terminals();
    return spaces().map((sp) => {
      const own = ags.filter((a) => a.space === sp.id)
        .sort((a, b) => (b.tab_name === "captain") - (a.tab_name === "captain") || a.seq - b.seq);
      if (!own.length) return null;
      const mine = new Set(own.map((a) => a.address));
      // Claude Code's own subagents and teammates (refreshInfo, from their transcripts): busy while
      // their transcript was written in the last 45 s.
      const claudeSubs = own.flatMap((a) => (shared("menagerie.crew")?.[a.address] ?? []).map((x) => ({
        address: `${a.address}#${x.id}`, status: Date.now() / 1000 - x.at < 45 ? "working" : "idle",
        title: x.desc || x.type || "subagent", model: x.model, sub: true, claude: true, parent: a.address })));
      const crew = [
        ...own.map((a) => ({ address: a.address, status: a.status, title: a.tab_name && !/^\d+$/.test(a.tab_name) ? a.tab_name : a.title })),
        ...terms.filter((x) => x.state === "live" && x.parent && mine.has(x.parent) && !mine.has(x.address))
          .map((x) => ({ address: x.address, status: x.status ?? "idle", title: x.name || x.where || x.agent || "helper", sub: true, parent: x.parent })),
        ...claudeSubs,
      ].map((c) => ({ ...c, pet: this.named(c.address, agentPet(c.address, c.title)) }));
      const task = this.tasks.find((t) => (t.status === "sea" || t.status === "harbor") && this.spaceOf(t)?.id === sp.id) ?? null;
      if (task) crew[0] = { ...crew[0], pet: petFor(task) };
      const status = sp.status ?? "idle";
      return { id: sp.id, space: sp, task, crew, status, color: th[status] ?? th.idle, name: task ? petFor(task).name : crew[0].pet.name };
    }).filter(Boolean);
  }

  // ---- names: a task's pet is named in its task (herd pet_name), an agent's in names.json -----

  named(address, pet) { return this.names[address] ? { ...pet, name: this.names[address] } : pet; }

  // Right-click / double-click a pet: its name turns into an input; Enter saves, Esc or leaving cancels.
  startRename(key, current, cx) {
    const input = InputState.new({ value: current });
    input.set_selected_range({ start: 0, end: current.length });
    input.on("submit", (_e, cx) => this.saveRename(cx));
    input.on("blur", (_e, cx) => { if (this.renaming?.input === input) { this.renaming = null; cx.notify(); } });
    this.renaming = { key, input };
    input.focus();
    cx.notify();
  }

  saveRename(cx) {
    const r = this.renaming;
    if (!r) return;
    this.renaming = null;
    const name = r.input.value().trim().slice(0, 24);
    if (r.key.startsWith("task:")) {
      const id = r.key.slice(5);
      const t = this.tasks.find((x) => x.id === id);
      if (t) t.pet_name = name || undefined;
      cx.spawn(async (cx) => { await this.herd(["set", id, `pet_name=${name}`]); await this.load(cx); });
    } else {
      if (name) this.names[r.key] = name; else delete this.names[r.key];
      cx.spawn(async (cx) => {
        try { this.names = await saveName(r.key, name); }
        catch (e) { notify({ title: "Couldn't save the name", body: String(e?.message ?? e).slice(0, 300), level: "error" }); }
        cx.notify();
      });
    }
    cx.notify();
  }

  // A pet's speech bubble: "?" waiting for your input (blocked), "!" finished unseen (done).
  bubble(status, id) {
    const th = theme();
    const ask = status === "blocked";
    return div().id(id).size(16).flex().items_center().justify_center().rounded(8).bg(th.chrome)
      .tooltip(ask ? "Needs your input" : "Finished while you weren't looking")
      .child(svg(`mods/menagerie/icons/${ask ? "asking" : "unread"}.svg`).size(14).text_color(ask ? th.blocked : th.accent));
  }

  // The name, or its input while it's being renamed.
  nameEl(key, name, el) {
    const th = theme();
    const r = this.renaming;
    if (r?.key === key) return div().flex_1().min_w(60).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => cx.stop_propagation())
      .on_key_down((e, cx) => { if (e.key === "escape") { this.renaming = null; cx.stop_propagation(); cx.notify(); } })
      .child(Input.new(r.input).h(20).px(4).rounded(4).bg(th.raised).border_1().border_color(th.accent).text_size(12).text_color(th.foreground));
    return el.child(name);
  }

  shipOf(t) { return this.fleet().find((s) => s.task?.id === t.id) ?? null; }

  // ---- actions --------------------------------------------------------------------------------

  add(cx) {
    const title = this.input.value().trim();
    if (!title) return;
    this.input.set_value("");
    cx.spawn(async (cx) => { await this.herd(["add", title]); await this.load(cx); });
  }

  // Talk the egg through with its groomer: open the running one, or start one and open it.
  refine(t, cx) {
    if (t.groomer && terminals().some((x) => x.address === t.groomer && x.state === "live")) run("terminal.peek", { terminal: t.groomer });
    else this.askBrief(t, cx);
  }

  // A plain todo (a meeting, an errand) skips the hatching: straight to Done.
  done(t, cx) {
    if (t.groomer) hc(["kill", t.groomer]).catch(() => null);
    cx.spawn(async (cx) => { await this.herd(["set", t.id, "status=docked", "groomer=", "cleaned=yes"]); await this.load(cx); });
  }

  // The groomer is an interactive Claude: it drafts the brief, then waits for your links and thoughts
  // (open it with Refine / Chat) and only marks the egg ready (hatchery) when you say so.
  // Before a groomer starts: an input for extra instructions on top of its prompt (Enter starts, empty is fine).
  askBrief(t, cx) {
    const input = InputState.new({ placeholder: "Extra instructions for the groomer (optional), Enter to start" });
    input.on("submit", (_e, cx) => this.startBrief(cx));
    this.briefing = { id: t.id, input };
    input.focus();
    cx.notify();
  }

  startBrief(cx) {
    const b = this.briefing;
    if (!b) return;
    this.briefing = null;
    const t = this.tasks.find((x) => x.id === b.id);
    if (t) this.groom(t, cx, { show: true, note: b.input.value().trim() });
    cx.notify();
  }

  // The instructions input with Start / Cancel (Esc), for card and dock.
  briefEl(t) {
    const th = theme();
    const b = this.briefing;
    if (b?.id !== t.id) return null;
    return v_flex().w_full().gap(4).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => cx.stop_propagation())
      .on_key_down((e, cx) => { if (e.key === "escape") { this.briefing = null; cx.stop_propagation(); if (this.view === "egg") this.closeEgg(); else cx.notify(); } })
      .child(Input.new(b.input).h(26).px(8).rounded(6).bg(th.raised).border_1().border_color(th.accent).text_size(12).text_color(th.foreground))
      .child(h_flex().gap(6)
        .child(this.btn(`brief-go-${t.id}`, "Start refining 💬", (cx) => this.startBrief(cx), { primary: true, tip: "Start the groomer with these instructions" }))
        .child(this.btn(`brief-x-${t.id}`, "Cancel", (cx) => { this.briefing = null; if (this.view === "egg") this.closeEgg(); else cx.notify(); })));
  }

  groom(t, cx, { show = false, note = "" } = {}) {
    if (t.groomer) hc(["kill", t.groomer]).catch(() => null);
    this.busy[t.id] = "summoning a groomer…";
    cx.notify();
    cx.spawn(async (cx) => {
      const name = `groom-${t.id}`.slice(0, 32);
      const r = await hc(["run", "--bg", "--json", "--no-parent", "--name", name, "--cwd", `${home()}/Developer`, "--label", `menagerie.task=${t.id}`,
        "claude", "--model", "haiku",
        "--allowedTools", ["Read,Grep,Glob,WebFetch,WebSearch,Bash(herd:*),Bash(ls:*),Bash(rg:*),Bash(find:*),Bash(git log:*),Bash(git ls-files:*),Bash(git remote:*)",
          "Bash(gh pr view:*),Bash(gh issue view:*),Bash(gh search:*)",
          "mcp__plugin_slack_slack__slack_read_thread,mcp__plugin_slack_slack__slack_search_public_and_private,mcp__claude_ai_Slack__slack_read_thread,mcp__claude_ai_Slack__slack_search_public_and_private"].join(","),
        "--", groomPrompt(t, note)]).catch((e) => ({ code: 1, stdout: "", stderr: String(e) }));
      let address = null;
      try { address = JSON.parse(r.stdout).address ?? null; } catch { /* not JSON */ }
      if (r.code || !address) notify({ title: "Couldn't start a groomer", body: (r.stderr || r.stdout).slice(0, 300), level: "error" });
      else {
        await this.herd(["set", t.id, "status=hatching", `groomer=${address}`]);
        if (show) run("terminal.peek", { terminal: address });
        else notify({ title: `🪺 Refining ${petFor(t).name}`, body: `${t.title}\nIts groomer drafts a brief, then waits for your input.`, level: "info", timeout: 8000,
          action: { name: "terminal.peek", args: { terminal: address } } });
      }
      delete this.busy[t.id];
      if (this.view === "egg") { this.closeEgg(); return; }
      await this.load(cx);
    });
  }

  launch(t, cx) {
    if (!t.folder) { notify({ title: "Where does it live?", body: "Groom it first, or `herd set <id> folder=…`.", level: "warning" }); return; }
    const pet = petFor(t);
    this.busy[t.id] = "rigging the ship…";
    cx.notify();
    cx.spawn(async (cx) => {
      const repo = t.folder.split("/").filter(Boolean).pop();
      const s = slug(`${pet.name}-${t.title}`);
      const branch = `herd/${s}`;
      const wt = `${home()}/.herdr/worktrees/${repo}/herd-${s}`;
      await exec("git", ["-C", t.folder, "fetch", "origin", "--quiet"], { timeout: 60000 }).catch(() => null);
      const base = (await exec("git", ["-C", t.folder, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).catch(() => null))?.stdout.trim() || "HEAD";
      const w = await exec("git", ["-C", t.folder, "worktree", "add", "-b", branch, wt, base], { timeout: 60000 })
        .catch((e) => ({ code: 1, stderr: String(e) }));
      if (w.code) {
        notify({ title: `${pet.name} couldn't set sail`, body: w.stderr.slice(0, 300), level: "error" });
      } else {
        const spaceName = `⛵ ${pet.name}`;
        run("space.new", { name: spaceName, folder: wt, tab: "captain", argv: ["claude"], task: launchPrompt(t), focus: false });
        await this.herd(["set", t.id, "status=sea", `worktree=${wt}`, `branch=${branch}`, `space_name=${spaceName}`, `launched=${new Date().toISOString()}`]);
        notify({ title: `⛵ ${pet.name} set sail`, body: t.title, level: "info", timeout: 5000 });
      }
      delete this.busy[t.id];
      await this.load(cx);
    });
  }

  goTo(t) {
    const sp = this.spaceOf(t);
    if (!sp) { notify({ title: "Ship not found", body: `No space for ${petFor(t).name}.`, level: "warning", timeout: 4000 }); return; }
    this.goSpace(sp.id);
  }

  goSpace(id) {
    if (shared("layout") === BOARD) run("layout.switch", { name: shared("menagerie.home") || "main" });
    run("space.select", { id });
  }

  // An untracked ship becomes a task at sea, keeping its captain's pet and name.
  adopt(ship, cx) {
    const cap = ship.crew[0];
    cx.spawn(async (cx) => {
      const sp = ship.space;
      const top = (await exec("git", ["-C", sp.folder || home(), "rev-parse", "--show-toplevel"]).catch(() => null))?.stdout.trim() || sp.folder;
      const r = await this.herd(["add", cap.title || sp.name, "--folder", top || "", "--project", (top || "").split("/").filter(Boolean).pop() ?? ""]);
      const id = r.stdout.trim();
      if (r.code || !id) { notify({ title: "Couldn't adopt", body: r.stderr.slice(0, 300), level: "error" }); return; }
      await this.herd(["set", id, "status=sea", `space_name=${sp.name}`, `worktree=${sp.folder}`, `pet_seed=${cap.address}`, `pet_name=${cap.pet.name}`, `launched=${new Date().toISOString()}`, "adopted=yes"]);
      await this.load(cx);
    });
  }

  // Docked: close its space and remove its worktree (git refuses if it has uncommitted changes).
  cleanUp(t, cx) {
    cx.spawn(async (cx) => {
      const sp = this.spaceOf(t);
      if (sp) run("space.close", { id: sp.id, confirmed: true });
      if (t.worktree && t.folder) {
        const r = await exec("git", ["-C", t.folder, "worktree", "remove", t.worktree]).catch((e) => ({ code: 1, stderr: String(e) }));
        if (r.code) notify({ title: "Worktree kept", body: r.stderr.slice(0, 300), level: "warning" });
      }
      await this.herd(["set", t.id, "cleaned=yes"]);
      await this.load(cx);
    });
  }

  remove(t, cx) {
    cx.spawn(async (cx) => {
      if (t.groomer && t.status === "hatching") await hc(["kill", t.groomer]).catch(() => null);
      await this.herd(["rm", t.id]);
      await this.load(cx);
    });
  }

  // A click that needs a second click within the same card to happen.
  twice(key, fn, cx) {
    if (this.confirm === key) { this.confirm = null; fn(); } else this.confirm = key;
    cx.notify();
  }

  // ---- pictures -------------------------------------------------------------------------------

  // Pictures are SVG files under the app home, written once; until one is, a blank box shows.
  // Render only asks whether one is ready; pictures() lists what the shown tasks need.
  pictures() {
    const th = theme();
    const out = new Map();
    const pet = (p, pose) => framesOf(pose).forEach((f) => out.set(`${SPRITE_DIR}/${spriteKey(p, pose, f)}.svg`, { pet: p, pose, f }));
    for (const t of this.tasks) {
      const st = this.state(t);
      pet(st.egg ? EGG : petFor(t), st.pose);
      if (t.status === "harbor") out.set(`${SHIP_DIR}/${shipKey(t.id, st.color)}.svg`, { make: () => shipSvg(t.id, st.color) });
    }
    if (this.view === "panel") for (const e of Object.values(this.log)) pet(this.logPet(e), this.logPose(e));
    out.set(`${SHIP_DIR}/waves-${th.working.replace("#", "")}.svg`, { make: () => wavesSvg(th.working) });
    for (const ship of this.fleet()) {
      const key = ship.task?.id ?? ship.id;
      out.set(`${SHIP_DIR}/${shipKey(key, ship.color)}.svg`, { make: () => shipSvg(key, ship.color) });
      ship.crew.forEach((c, i) => pet(c.pet, i === 0 && ship.task?.status === "harbor" ? "done" : poseOf(c.status)));
      for (const c of ship.crew) if (!c.sub && ship.crew.some((k) => k.parent === c.address)) {
        const col = th[c.status] ?? th.idle;
        out.set(`${SHIP_DIR}/${shipKey(c.address, col)}.svg`, { make: () => shipSvg(c.address, col) });
      }
    }
    return out;
  }

  want(rel) { return this.ready.has(rel); }

  writeWanted(cx) {
    if (checking() || this.writing) return;
    const jobs = [...this.pictures()].filter(([rel]) => !this.ready.has(rel) && !this.failed?.has(rel));
    if (!jobs.length) return;
    this.writing = true;
    cx.spawn(async (cx) => {
      const res = await Promise.allSettled(jobs.map(([rel, j]) => (j.make ? this.store.ensureFile(rel, j.make) : this.store.ensure(j.pet, j.pose, j.f))));
      res.forEach((r, i) => {
        if (r.status === "fulfilled") this.ready.add(r.value);
        else { (this.failed ??= new Set()).add(jobs[i][0]); console.error(`menagerie: ${r.reason}`); }
      });
      this.writing = false;
      this.fresh = 3;
      cx.notify();
    });
  }

  // One frame at a time: working pets flip frames on the 1 s tick (a redraw a second), the rest
  // stand still. (Opacity loops per pet redrew the window every frame: CPU/GPU and stutter.)
  sprite(pet, pose, size) {
    const paths = framesOf(pose).map((f) => `${SPRITE_DIR}/${spriteKey(pet, pose, f)}.svg`);
    if (!paths.every((x) => this.want(x))) return div().w(size).h(size).flex_none();
    const i = pose === "work" ? (this.tick ?? 0) % paths.length : 0;
    return petImage([paths[i]], pose, size);
  }

  ship(id, color, w) {
    const rel = `${SHIP_DIR}/${shipKey(id, color)}.svg`;
    return this.want(rel) ? image(rel).w(w).h(w / 2).flex_none() : div().w(w).h(w / 2);
  }

  waves(color) {
    const rel = `${SHIP_DIR}/waves-${color.replace("#", "")}.svg`;
    return this.want(rel) ? image(rel).w(384).h(16) : div();
  }

  // ---- what each task looks like --------------------------------------------------------------

  // The task's live state: its pet's pose, a word and a colour.
  state(t) {
    const th = theme();
    if (this.busy[t.id]) return { pose: "egg-crack", egg: true, text: this.busy[t.id], color: th.working };
    switch (t.status) {
      case "nest": return { pose: "egg", egg: true, text: `laid ${ago(t.created)} ago${t.source === "slack" ? " · from Slack" : ""}`, color: th.muted };
      case "hatching": return { pose: "egg-crack", egg: true, text: "hatching (grooming)…", color: th.working };
      case "hatchery": return { pose: "plain", text: "ready to sail", color: th.accent };
      case "sea": {
        const ship = this.shipOf(t);
        if (!ship) return { pose: "idle", text: "lost at sea (no space)", color: th.dim };
        const st = ship.status;
        return { pose: poseOf(st), text: this.word(st, t), color: ship.color, ship, status: st };
      }
      case "harbor": return { pose: "done", text: "PR ready for review", color: th.done, ship: this.shipOf(t) };
      case "docked": return { pose: "idle", text: `docked · ${t.pr_state ?? "merged"}`, color: th.dim };
      default: return { pose: "plain", text: t.status, color: th.muted };
    }
  }

  word(st, t) {
    return st === "blocked" ? (t?.note ? `hailing you: ${t.note}` : "hailing you")
      : st === "working" ? (t?.launched ? `under sail · ${ago(t.launched)}` : "under sail")
      : st === "done" ? "land ho, take a look" : "at anchor";
  }

  petPic(t, st, size) { return this.sprite(st.egg ? EGG : petFor(t), st.pose, size); }

  // A trailing glyph in the label (▶ → ↗ ⟳ ⤢ ↩ 🪄 👁) becomes its icon; → goes after the text.
  btn(id, label, fn, { primary = false, tip } = {}) {
    const th = theme();
    const g = Object.keys(ICON).find((k) => label.includes(k));
    const text = g ? label.replace(g, "").replace(/\s+/g, " ").trim() : label;
    const icon = g && svg(`mods/menagerie/icons/${ICON[g]}.svg`).size(g === "▶" ? 10 : 12).flex_none()
      .text_color(primary ? th.accent_foreground : th.muted);
    let b = h_flex().id(id).px(text ? 9 : 7).h(24).gap(5).items_center().flex_none().rounded(12).text_size(11.5).font_medium().cursor_pointer()
      .bg(primary ? th.accent : th.raised).text_color(primary ? th.accent_foreground : th.foreground)
      .when(!primary, (el) => el.border_1().border_color(th.border))
      .hover((s) => (primary ? s.opacity(0.88) : s.border_color(th.accent)))
      .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); })
      .when(Boolean(icon) && g !== "→", (el) => el.child(icon))
      .when(Boolean(text), (el) => el.child(text))
      .when(Boolean(icon) && g === "→", (el) => el.child(icon));
    if (tip) b = b.tooltip(tip);
    return b;
  }

  chip(text, color) {
    const th = theme();
    return div().px(6).h(18).flex().items_center().rounded(5).bg(th.raised).text_size(10.5).text_color(color ?? th.muted).child(text);
  }

  // A ship at sea: key picks the hull, the captain stands at the mast, up to three crew at the bow.
  scene(key, color, crew, moving, captainPose) {
    const th = theme();
    const deck = h_flex().absolute().left(16).top(26).gap(2).items_end()
      .children(crew.slice(1, 4).map((c) => this.sprite(c.pet, poseOf(c.status), 20)))
      .child(div().w(4))
      .when(crew.length > 0, (el) => el.child(this.sprite(crew[0].pet, captainPose ?? poseOf(crew[0].status), 26)));
    let hull = div().relative().w(144).h(72).child(this.ship(key, color, 144)).child(deck);
    moving = moving && this.view === "board"; // looping animations repaint every frame: only on the full board
    hull = moving ? hull.loop("top", { from: 0, to: 2, period: 1800 }) : hull;
    let waves = div().absolute().bottom(2).left(-32).child(this.waves(th.working));
    if (moving) waves = waves.loop("left", { from: -32, to: 0, period: 2600, easing: "linear" });
    return div().relative().w_full().h(84).rounded(8).bg(th.canvas).overflow_hidden()
      .child(waves)
      .child(div().absolute().bottom(4).left(12).child(hull))
      .when(crew.length > 4, (el) => el.child(div().absolute().top(6).right(8).text_size(10.5).text_color(th.muted).child(`+${crew.length - 4} crew`)));
  }

  taskScene(t, st) {
    const crew = st.ship?.crew ?? [{ address: t.id, status: "idle", pet: petFor(t) }];
    return this.scene(t.id, st.color, crew, st.status === "working", st.pose);
  }

  // A space nobody made a task for: its agents as pets, and a button to adopt it as a task.
  shipCard(ship) {
    const th = theme();
    const cap = ship.crew[0];
    const rar = rarity(cap.pet.rarity);
    return v_flex().id(`ship-${ship.id}`).w_full().gap(7).p(10).rounded(10).bg(th.surface)
      .border_1().border_color(ship.status === "blocked" ? ship.color : th.border).border_dashed()
      .hover((s) => s.border_color(th.accent)).cursor_pointer()
      .on_click(() => this.goSpace(ship.space.id))
      .child(h_flex().gap(8).items_center()
        .child(this.sprite(cap.pet, poseOf(cap.status), 40))
        .child(v_flex().flex_1().gap(1).overflow_hidden()
          .child(h_flex().gap(6).items_center()
            .child(div().text_size(13.5).font_semibold().text_color(th.foreground).child(cap.pet.name))
            .child(div().text_size(10.5).text_color(rar?.color ?? th.dim).child(`${"★".repeat(rar?.stars ?? 1)} ${cap.pet.speciesName}`)))
          .child(div().text_size(11).text_color(ship.color).truncate().child(`${this.word(ship.status)} · untracked`))))
      .child(div().text_size(12.5).text_color(th.foreground).whitespace_normal().child(cap.title || ship.space.name))
      .child(h_flex().flex_wrap().gap(4).child(this.chip(ship.space.name, th.accent)).when(ship.crew.length > 1, (el) => el.child(this.chip(`crew ×${ship.crew.length}`, th.working))))
      .child(this.scene(ship.id, ship.color, ship.crew, ship.status === "working"))
      .child(h_flex().gap(6)
        .child(this.btn(`go-${ship.id}`, "Board ship →", () => this.goSpace(ship.space.id), { primary: ship.status === "blocked" }))
        .child(this.btn(`adopt-${ship.id}`, "Adopt as task", (cx) => this.adopt(ship, cx), { tip: "Track it on the board until its PR is in harbor" })));
  }

  card(t) {
    const th = theme();
    const st = this.state(t);
    const pet = petFor(t);
    const rar = rarity(pet.rarity);
    const open = this.open === t.id;
    const pr = this.pr[t.id];
    const hatched = !st.egg;
    const actions = [];
    const k = (a) => `${a}-${t.id}`;
    if (this.busy[t.id]) { /* nothing to click while it runs */ }
    else if (t.status === "nest") {
      actions.push(this.btn(k("refine"), "Refine 💬", (cx) => this.refine(t, cx), { primary: true, tip: "Talk it through with a groomer: add links, context, thoughts" }));
      actions.push(this.btn(k("done"), "Done ✓", (cx) => this.done(t, cx), { tip: "A plain todo: straight to Done" }));
    } else if (t.status === "hatching") {
      actions.push(this.btn(k("chat"), "Chat 💬", (cx) => this.refine(t, cx), { primary: true, tip: "Its groomer: add links, context, thoughts; say when it's ready" }));
      actions.push(this.btn(k("done"), "Done ✓", (cx) => this.done(t, cx), { tip: "Straight to Done" }));
      actions.push(this.btn(k("ungroom"), "Back to nest", (cx) => { hc(["kill", t.groomer ?? ""]).catch(() => null); cx.spawn(async (cx) => { await this.herd(["set", t.id, "status=nest", "groomer="]); await this.load(cx); }); }));
    } else if (t.status === "hatchery") {
      actions.push(this.btn(k("launch"), `Set sail ▶${(Number(t.team) || 1) > 1 ? ` ×${t.team}` : ""}`, (cx) => this.launch(t, cx), { primary: true, tip: "Worktree + new space + Claude with the brief" }));
      actions.push(this.btn(k("regroom"), "Refine 💬", (cx) => this.refine(t, cx), { tip: "Back to its groomer for more input" }));
      actions.push(this.btn(k("done"), "Done ✓", (cx) => this.done(t, cx), { tip: "Done without sailing" }));
    } else if (t.status === "sea") actions.push(this.btn(k("go"), "Board ship →", () => this.goTo(t), { primary: st.status === "blocked" }));
    else if (t.status === "harbor") {
      if (t.pr) actions.push(this.btn(k("pr"), "Open PR ↗", () => exec("open", [t.pr]).catch(() => null), { primary: true }));
      actions.push(this.btn(k("go"), "Board ship →", () => this.goTo(t)));
    } else if (t.status === "docked" && t.cleaned !== "yes") {
      actions.push(this.btn(k("clean"), this.confirm === k("clean") ? "Sure? click again" : "Clean up", (cx) => this.twice(k("clean"), () => this.cleanUp(t, cx), cx), { tip: "Close the space and remove the worktree" }));
    }
    if (["nest", "hatchery", "docked"].includes(t.status)) {
      actions.push(this.btn(k("rm"), this.confirm === k("rm") ? "Delete?" : "×", (cx) => this.twice(k("rm"), () => this.remove(t, cx), cx), { tip: "Delete the task" }));
    }

    const chips = [
      t.project && this.chip(t.project, th.accent),
      t.area && this.chip(t.area.length > 28 ? `…${t.area.slice(-27)}` : t.area),
      ...(t.components ?? []).slice(0, 3).map((c) => this.chip(c)),
      (Number(t.team) || 1) > 1 && this.chip(`crew ×${t.team}`, th.working),
      pr && this.chip(pr.ci === "pass" ? "CI ✓" : pr.ci === "fail" ? "CI ✗" : "CI …", pr.ci === "pass" ? th.done : pr.ci === "fail" ? th.blocked : th.working),
      pr?.review && this.chip(pr.review.toLowerCase().replace("_", " "), pr.review === "APPROVED" ? th.done : th.muted),
    ].filter(Boolean);

    return v_flex().id(`card-${t.id}`).w_full().gap(7).p(10).rounded(10).bg(th.surface)
      .border_1().border_color(st.status === "blocked" || t.status === "harbor" ? st.color : th.border)
      .hover((s) => s.border_color(th.accent)).cursor_pointer()
      .on_click((_e, cx) => { this.open = open ? null : t.id; this.confirm = null; cx.notify(); })
      .child(h_flex().gap(8).items_center()
        .child(this.petPic(t, st, 40))
        .child(v_flex().flex_1().gap(1).overflow_hidden()
          .child(h_flex().gap(6).items_center()
            .child(hatched ? this.nameEl(`task:${t.id}`, pet.name, div().id(`name-${t.id}`).text_size(13.5).font_semibold().text_color(th.foreground).tooltip("Double-click to rename")
              .on_mouse_down("left", (e, cx) => { if (e.click_count === 2) { cx.stop_propagation(); this.startRename(`task:${t.id}`, pet.name, cx); } }))
              : div().text_size(13.5).font_semibold().text_color(th.muted).child("Egg"))
            .when(hatched, (el) => el.child(div().text_size(10.5).text_color(rar?.color ?? th.dim).child(`${"★".repeat(rar?.stars ?? 1)} ${pet.speciesName}${pet.shiny ? " ✨" : ""}`))))
          .child(div().text_size(11).text_color(st.color).truncate().child(st.text))))
      .child(div().text_size(12.5).text_color(th.foreground).whitespace_normal().child(t.title))
      .when(chips.length > 0, (el) => el.child(h_flex().flex_wrap().gap(4).children(chips)))
      .when(t.status === "sea" || t.status === "harbor", (el) => el.child(this.taskScene(t, st)))
      .when(open, (el) => el.child(this.details(t)))
      .when(this.briefing?.id === t.id, (el) => el.child(this.briefEl(t)))
      .when(actions.length > 0 && this.briefing?.id !== t.id, (el) => el.child(h_flex().gap(6).flex_wrap().children(actions)));
  }

  details(t) {
    const th = theme();
    const row = (label, text) => text ? v_flex().gap(2)
      .child(div().text_size(10).text_color(th.dim).child(label.toUpperCase()))
      .child(div().text_size(11.5).text_color(th.muted).whitespace_normal().child(text.length > 900 ? `${text.slice(0, 900)}…` : text)) : null;
    return v_flex().gap(6).p(8).rounded(7).bg(th.canvas).children([
      row("request", t.body),
      row("brief", t.brief),
      row("source", t.url),
      row("pr", t.pr),
      row("branch", t.branch),
      row("id", `${t.id}  ·  herd show ${t.id}`),
    ].filter(Boolean));
  }

  // ---- views ----------------------------------------------------------------------------------

  render(cx) {
    usePetStyle(layoutOptions().pets); // Settings > Look: Pet style
    if (this.view === "egg") return this.eggCard();
    return this.view === "dock" ? this.dock() : this.view === "sidebar" ? this.sidebar() : this.view === "panel" ? this.panel() : this.board();
  }

  // ---- the New egg card: ＋ opens it over the view; title plus optional details, link and repo ----

  // ＋ / ⌘⇧E from any view: the New egg card as a dialog over the window (its own Menagerie copy).
  newEgg() {
    openOverlay({ mod: "menagerie", kind: "dialog", modal: true, frame: "none", width: 480, height: 430,
      props: { view: "egg", title: this.input.value().trim() } });
    this.input.set_value("");
  }

  openEgg(prefill) {
    const title = InputState.new({ placeholder: "What needs doing?", value: prefill });
    const body = TextareaState.new({ placeholder: "Details, context, acceptance (optional)", rows: 4 });
    const url = InputState.new({ placeholder: "Link: Slack thread, issue, PR (optional)" });
    const folder = InputState.new({ placeholder: "Repo folder, e.g. ~/Developer/my-org/my-repo (optional)" });
    for (const i of [title, url, folder]) i.on("submit", (_e, cx) => this.layEgg(cx));
    this.egg = { title, body, url, folder, error: null, laid: null };
    title.focus();
  }

  closeEgg() { closeOverlay(props().overlay); }

  layEgg(cx, { refine = false } = {}) {
    const e = this.egg;
    if (!e) return;
    const title = e.title.value().trim();
    if (!title) { e.error = "A title is needed."; e.title.focus(); cx.notify(); return; }
    const body = e.body.value().trim();
    const url = e.url.value().trim();
    const folder = e.folder.value().trim().replace(/^~(?=\/|$)/, home()).replace(/\/+$/, "");
    const args = ["add", title, ...(body ? ["--body", body] : []), ...(url ? ["--url", url] : []),
      ...(folder ? ["--folder", folder, "--project", folder.split("/").pop()] : [])];
    cx.spawn(async (cx) => {
      const r = await this.herd(args);
      const id = r.stdout.trim();
      if (r.code || !id) { if (this.egg === e) { e.error = (r.stderr || "herd add failed").trim().slice(0, 200); cx.notify(); } return; }
      if (!refine) { this.closeEgg(); return; }
      await this.load(cx);
      const t = this.tasks.find((x) => x.id === id);
      if (!t) { this.closeEgg(); return; }
      e.laid = id; // the card turns into the groomer instructions step
      this.askBrief(t, cx);
    });
  }

  eggCard() {
    const th = theme();
    const e = this.egg;
    const field = (label, el) => v_flex().gap(3).child(div().text_size(10).text_color(th.dim).child(label.toUpperCase())).child(el);
    const box = (s) => Input.new(s).h(28).px(8).rounded(6).bg(th.raised).border_1().border_color(th.border).text_size(12.5).text_color(th.foreground);
    const laid = e.laid && this.tasks.find((x) => x.id === e.laid);
    const head = (title) => h_flex().items_center().gap(8)
      .child(div().text_size(18).child("🥚"))
      .child(div().flex_1().text_size(14).font_semibold().text_color(th.foreground).child(title))
      .child(this.btn("egg-x", "×", () => this.closeEgg(), { tip: laid ? "Close: the egg stays in the Inbox" : "Cancel (Esc)" }));
    const card = v_flex().id("egg-card").size_full().gap(10).p(14).rounded(10).bg(th.surface).border_1().border_color(th.border).shadow_lg()
      .on_key_down((ev, cx) => { if (ev.key === "escape") { cx.stop_propagation(); this.closeEgg(); } });
    if (laid) return card.child(head(`Refine ${petFor(laid).name}`))
      .child(div().text_size(12).text_color(th.muted).whitespace_normal().child(laid.title))
      .child(this.busy[laid.id] ? div().text_size(12).text_color(th.working).child(this.busy[laid.id]) : this.briefEl(laid) ?? div());
    return card
        .child(head("New egg"))
        .child(field("Title", box(e.title)))
        .child(field("Details", Textarea.new(e.body).w_full().px(8).py(4).rounded(6).bg(th.raised).border_1().border_color(th.border).text_size(12.5).text_color(th.foreground)))
        .child(field("Link", box(e.url)))
        .child(field("Repo", box(e.folder)))
        .when(Boolean(e.error), (el) => el.child(div().text_size(11.5).text_color(th.blocked).child(e.error)))
        .child(h_flex().gap(6).items_center()
          .child(this.btn("egg-lay", "Lay egg ✓", (cx) => this.layEgg(cx), { primary: true, tip: "Into the Inbox (Enter)" }))
          .child(this.btn("egg-refine", "Lay & refine 💬", (cx) => this.layEgg(cx, { refine: true }), { tip: "Lay it, then start a groomer with your instructions" }))
          .child(div().flex_1())
          .child(div().text_size(10.5).text_color(th.dim).child("Esc to cancel")));
  }

  board() {
    const th = theme();
    const counts = Object.fromEntries(COLUMNS.map((c) => [c.id, this.tasks.filter((t) => c.statuses.includes(t.status)).length]));
    return v_flex().id("root").size_full().bg(th.canvas)
      .child(h_flex().h(54).px(16).gap(12).items_center().bg(th.chrome).border_b_1().border_color(th.border)
        .child(div().text_size(16).font_semibold().text_color(th.foreground).child("🐾 Menagerie"))
        .child(div().text_size(11.5).text_color(th.muted).child(`🥚 ${counts.nest}  🐣 ${counts.hatchery}  ⛵ ${this.fleet().length}  ⚓ ${counts.harbor}`))
        .child(div().flex_1().child(Input.new(this.input).h(30).px(10).rounded(8).bg(th.raised).text_size(13).text_color(th.foreground)))
        .child(this.btn("new-egg", "＋ New egg", () => this.newEgg(), { primary: true, tip: "Lay an egg with details, link and repo (⌘⇧E)" }))
        .child(this.btn("slack", this.syncing ? "Syncing Slack…" : "Sync Slack ⟳", (cx) => this.syncSlack(cx), { tip: `Messages you reacted :herd: to${this.synced ? ` · last: ${this.synced}` : ""}` }))
        .child(this.btn("back", "Back to ships ↩", () => run("layout.switch", { name: shared("menagerie.home") || "main" }))))
      .child(h_flex().id("columns").flex_1().gap(10).p(12).items_start().overflow_hidden()
        .children(COLUMNS.map((c) => {
          const list = this.tasks.filter((t) => c.statuses.includes(t.status))
            .sort((a, b) => (c.id === "sea" ? (this.spaceOf(b)?.status === "blocked") - (this.spaceOf(a)?.status === "blocked") : 0));
          const shown = c.id === "docked" ? list.slice(0, 12) : list;
          const wild = c.id === "sea" ? this.fleet().filter((s) => !s.task) : [];
          return v_flex().flex_1().min_w(230).h_full().rounded(12).bg(th.chrome).border_1().border_color(th.border)
            .child(h_flex().px(12).pt(10).pb(8).gap(8).items_center()
              .child(div().text_size(13).font_semibold().text_color(th.foreground).child(c.title))
              .child(div().px(6).rounded(8).bg(th.raised).text_size(11).text_color(th.muted).child(String(list.length + wild.length)))
              .child(div().flex_1().text_size(10.5).text_color(th.dim).truncate().child(c.hint)))
            .child(v_flex().id(`col-${c.id}`).flex_1().gap(8).px(8).pb(8).overflow_y_scrollbar()
              .when(shown.length + wild.length === 0, (el) => el.child(div().p(12).text_size(11.5).text_color(th.dim).child(
                c.id === "nest" ? "Empty nest. Type above, `herd add`, or react :herd: in Slack." : "—")))
              .children(shown.map((t) => this.card(t)))
              .children(wild.map((s) => this.shipCard(s))));
        })));
  }

  // The right panel (⌘⇧B): the board's columns stacked, newest
  // work first, as the same cards. Docked tasks are left to the full board.
  panel() {
    const th = theme();
    const order = ["harbor", "sea", "hatchery", "nest"];
    const sections = order.map((id) => COLUMNS.find((c) => c.id === id))
      .map((c) => ({ c, list: this.tasks.filter((t) => c.statuses.includes(t.status)) }))
      .filter((x) => x.list.length);
    return v_flex().id("root").size_full().bg(th.chrome)
      .child(h_flex().flex_none().h(36).px(10).gap(8).items_center().border_b_1().border_color(th.border)
        .child(h_flex().flex_none().gap(1).p(1).rounded(6).border_1().border_color(th.border).text_size(11.5)
          .children([["board", "🐾 Board"], ["log", `📜 Logbook ${Object.values(this.log).filter((e) => e.state === "OPEN").length || ""}`]].map(([id, label]) =>
            h_flex().id(`tab-${id}`).h(22).px(8).items_center().rounded(5).cursor_pointer()
              .text_color(this.panelTab === id ? th.foreground : th.dim).when(this.panelTab === id, (el) => el.bg(th.raised))
              .hover((s) => s.text_color(th.foreground)).on_click((_e, cx) => { this.panelTab = id; cx.notify(); }).child(label.trim()))))
        .child(div().flex_1())
        .child(this.btn("new-egg", "＋", () => this.newEgg(), { tip: "New egg with details (⌘⇧E)" }))
        .child(this.btn("slack", this.syncing ? "Syncing…" : "⟳ Slack", (cx) => this.syncSlack(cx), { tip: `Messages you reacted :herd: to${this.synced ? ` · last: ${this.synced}` : ""}` }))
        .child(this.btn("board", "Board ⤢", () => run("layout.switch", { name: BOARD }), { tip: "The whole board (⌘⇧L)" })))
      .when(this.panelTab === "log", (el) => el.child(this.logView()))
      .when(this.panelTab !== "log", (el) => el.child(div().flex_none().px(10).pt(8).child(Input.new(this.input).h(28).px(8).rounded(6).bg(th.raised).text_size(12).text_color(th.foreground)))
      .child(v_flex().id("cards").flex_1().gap(8).p(10).overflow_y_scrollbar()
        .when(sections.length === 0, (el) => el.child(div().p(8).text_size(11.5).text_color(th.dim).child("Empty nest. Type above, `herd add`, or react :herd: in Slack.")))
        .children(sections.flatMap(({ c, list }) => [
          h_flex().id(`sec-${c.id}`).flex_none().gap(6).pt(4).items_center()
            .child(div().text_size(11.5).font_semibold().text_color(th.muted).child(c.title))
            .child(div().text_size(11).text_color(th.dim).child(String(list.length))),
          ...list.map((t) => this.card(t)),
        ]))));
  }

  // A logbook entry's pet: its task's (renames follow), else the agent's as it was when found.
  logPet(e) {
    const t = e.task && this.tasks.find((x) => x.id === e.task);
    return t ? petFor(t) : this.named(e.seed, { ...agentPet(e.seed, e.title_of ?? e.pet), name: e.pet });
  }

  logPose(e) { return e.state === "MERGED" ? "done" : e.state === "OPEN" && !e.draft ? "work" : "idle"; }

  // The Logbook: PRs your pets opened, open ones first (needing you on top), then merged and closed.
  logView() {
    const th = theme();
    const all = Object.values(this.log).sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
    const SECTIONS = [
      { id: "review", label: "Awaiting review", color: th.done, test: (e) => e.state === "OPEN" && !e.draft },
      { id: "draft", label: "Drafts", color: th.working, test: (e) => e.state === "OPEN" && e.draft },
      { id: "merged", label: "Merged", color: th.accent, test: (e) => e.state === "MERGED" },
      { id: "closed", label: "Closed", color: th.dim, test: (e) => e.state === "CLOSED" },
    ];
    const row = (e) => {
      const p = this.logPet(e);
      const chips = [
        e.state === "OPEN" && e.ci && this.chip(e.ci === "pass" ? "CI ✓" : e.ci === "fail" ? "CI ✗" : "CI …", e.ci === "pass" ? th.done : e.ci === "fail" ? th.blocked : th.working),
        e.state === "OPEN" && e.review && this.chip(e.review.toLowerCase().replace("_", " "), e.review === "APPROVED" ? th.done : e.review === "CHANGES_REQUESTED" ? th.blocked : th.muted),
      ].filter(Boolean);
      return h_flex().id(`pr-${e.url}`).w_full().gap(8).px(8).py(6).items_center().rounded(8).cursor_pointer()
        .hover((s) => s.bg(th.hover)).tooltip(e.url)
        .on_click(() => exec("open", [e.url]).catch(() => null))
        .child(this.sprite(p, this.logPose(e), 28))
        .child(v_flex().flex_1().gap(2).overflow_hidden()
          .child(div().text_size(12).text_color(e.state === "CLOSED" ? th.muted : th.foreground).truncate().child(e.title ?? e.url))
          .child(h_flex().gap(5).items_center().text_size(10.5).overflow_hidden()
            .child(div().font_semibold().text_color(th.muted).flex_none().child(p.name))
            .child(div().min_w(0).text_color(th.dim).truncate().child(`${e.repo?.split("/")[1] ?? ""}#${e.number ?? ""}`))
            .child(div().text_color(th.dim).flex_none().child(`· ${ago(e.at)}`))
            .children(chips.map((c) => c.flex_none()))))
        .child(svg("mods/menagerie/icons/external.svg").size(12).flex_none().text_color(th.dim));
    };
    const rows = [];
    for (const sec of SECTIONS) {
      const list = all.filter(sec.test);
      if (!list.length) continue;
      const shown = sec.id === "merged" || sec.id === "closed" ? list.slice(0, 15) : list;
      rows.push(h_flex().id(`lsec-${sec.id}`).flex_none().gap(6).pt(rows.length ? 10 : 2).px(8).items_center()
        .child(div().size(6).rounded(3).bg(sec.color))
        .child(div().text_size(11.5).font_semibold().text_color(th.muted).child(sec.label))
        .child(div().text_size(11).text_color(th.dim).child(String(list.length))));
      rows.push(...shown.map(row));
    }
    return v_flex().id("logbook").flex_1().gap(1).p(6).overflow_y_scrollbar()
      .when(rows.length === 0, (el) => el.child(div().p(8).text_size(11.5).text_color(th.dim).child("No PRs yet. They show up here when a pet opens one (checked every 2 min).")))
      .children(rows);
  }

  // The sidebar's fleet: in sections by state (nautical
  // names), each agent a pet row naming its ship (space); sub-agents nested under who started them.
  sidebar() {
    const th = theme();
    const SECTIONS = [
      { id: "blocked", label: "Hailing", color: th.blocked },
      { id: "harbor", label: "In harbor", color: th.done },
      { id: "done", label: "Land ho", color: th.done },
      { id: "working", label: "Sailing", color: th.working },
      { id: "idle", label: "Anchored", color: th.idle },
    ];
    // Grouped by status (nautical sections) or by space (every space, agents or not); remembered.
    if (this.petsBy === undefined) { try { this.petsBy = localStorage.getItem("pets.by") || "state"; } catch { this.petsBy = "state"; } }
    const by = (v) => (_e, cx) => { this.petsBy = v; try { localStorage.setItem("pets.by", v); } catch {} cx.notify(); };
    const tab = (id, label, on, fn) => h_flex().id(`by-${id}`).h(18).px(6).flex_none().items_center().rounded(4).cursor_pointer()
      .text_color(on ? th.foreground : th.dim).when(on, (el) => el.bg(th.raised))
      .hover((s) => s.text_color(th.foreground)).on_click(fn).child(label);
    // Top-level agents with where they sail and what they started.
    const pets = [];
    for (const ship of this.fleet()) {
      const subs = ship.crew.filter((c) => c.sub);
      ship.crew.filter((c) => !c.sub).forEach((c, i) => {
        const harbor = i === 0 && ship.task?.status === "harbor";
        pets.push({ c, ship, task: i === 0 ? ship.task : null, section: harbor ? "harbor" : c.status, kids: subs.filter((x) => x.parent === c.address) });
      });
    }
    const petRow = (x) => {
      const { c, ship } = x;
      const captain = x.kids.length > 0;
      const harbor = x.section === "harbor";
      const color = harbor ? th.done : th[c.status] ?? th.idle;
      const where = ship.task ? `⛵ ${ship.name}` : ship.space.name;
      const key = x.task ? `task:${x.task.id}` : c.address;
      const unread = c.status === "done" || c.status === "blocked";
      return h_flex().id(`pet-${c.address}`).w_full().gap(8).px(8).py(4).items_center().rounded(6).cursor_pointer()
        .when(ship.space.active && agents().find((a) => a.address === c.address)?.focused, (el) => el.bg(th.selected))
        .hover((s) => s.bg(th.hover))
        .on_click(() => run("agent.focus", { terminal: c.address }))
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.startRename(key, c.pet.name, cx); })
        .on_mouse_down("left", (e, cx) => { if (e.click_count === 2) this.startRename(key, c.pet.name, cx); })
        .child(div().relative().flex_none().child(captain
          // A captain: its pet at the helm of its own ship, the crew on deck beside it (up to three;
          // all of them are listed under it).
          ? div().relative().w(56).h(32).flex_none()
            .child(div().absolute().left(0).bottom(0).child(this.ship(c.address, th[c.status] ?? th.idle, 56)))
            .child(div().absolute().left(4).top(6).child(this.sprite(c.pet, harbor ? "done" : poseOf(c.status), 18)))
            .children(this.onDeck(x.kids).map((k, i) => div().absolute().left(23 + i * 10).top(11).child(this.sprite(k.pet, poseOf(k.status), 13))))
          : this.sprite(c.pet, harbor ? "done" : poseOf(c.status), 26))
          // Unread: a speech bubble on the pet: ? it needs your input, ! it finished while you weren't looking.
          .when(unread, (el) => el.child(this.bubble(c.status, `bubble-${c.address}`).absolute().top(-5).right(-7))))
        .child(v_flex().flex_1().overflow_hidden()
          .child(h_flex().gap(5).items_center()
            .child(this.nameEl(key, c.pet.name, div().text_size(12.5).font_semibold().text_color(th.foreground).flex_none()))
            .when(captain, (el) => el.child(div().px(4).rounded(4).bg(th.raised).text_size(10).text_color(th.working).flex_none().child(`⛵ ×${x.kids.length}`)))
            .child(div().flex_1().text_size(11.5).text_color(unread ? th.foreground : th.muted).truncate().child(c.title ?? "")))
          .child(h_flex().gap(4).text_size(10.5).overflow_hidden()
            .child(div().text_color(th.dim).flex_none().child(where))
            .child(div().text_color(th.dim).child("·"))
            .child(div().text_color(color).truncate().child(harbor ? "⚓ PR ready for review" : this.word(c.status, x.task)))));
    };
    const kidRow = (k) => h_flex().id(`pet-${k.address}`).w_full().gap(6).pl(26).pr(8).py(2).items_center().rounded(6).cursor_pointer()
      .hover((s) => s.bg(th.hover))
      .on_click(() => (k.claude ? run("agent.focus", { terminal: k.parent }) : run("terminal.peek", { terminal: k.address })))
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.startRename(k.address, k.pet.name, cx); })
      .on_mouse_down("left", (e, cx) => { if (e.click_count === 2) this.startRename(k.address, k.pet.name, cx); })
      .child(div().w(1).h(18).bg(th.border))
      .child(this.sprite(k.pet, poseOf(k.status), 18))
      .child(this.nameEl(k.address, k.pet.name, div().text_size(11).text_color(th.muted).flex_none()))
      .child(div().flex_1().text_size(10.5).text_color(th[k.status] ?? th.dim).truncate().child(`${k.title} · ${k.status === "working" ? "hauling" : "on watch"}`));
    const more = (x, n) => h_flex().id(`more-${x.c.address}`).pl(34).py(1).text_size(10.5).text_color(th.dim).cursor_pointer()
      .hover((s) => s.text_color(th.foreground))
      .on_click((_e, cx) => { this.crewOpen ??= new Set(); this.crewOpen.has(x.c.address) ? this.crewOpen.delete(x.c.address) : this.crewOpen.add(x.c.address); cx.notify(); })
      .child(n > 0 ? `+${n} more crew` : "fold crew");
    // Unread first the ones waiting on you, then the finished ones.
    const unread = pets.map((x) => x.c).filter((c) => c.status === "blocked" || c.status === "done")
      .sort((a, b) => (b.status === "blocked") - (a.status === "blocked"));
    const rows = [];
    const groups = this.petsBy === "space"
      ? spaces().map((sp) => ({ id: `sp-${sp.id}`, label: sp.name, color: th[sp.status] ?? th.idle, space: sp, list: pets.filter((x) => x.ship.space.id === sp.id) }))
      : SECTIONS.map((sec) => ({ ...sec, list: pets.filter((x) => x.section === sec.id) })).filter((g) => g.list.length);
    for (const sec of groups) {
      const list = sec.list;
      rows.push(h_flex().id(`sec-${sec.id}`).h(26).mt(rows.length ? 8 : 2).px(8).gap(6).flex_none().items_center().rounded(6).text_size(11.5)
        .text_color(sec.space?.active ? th.foreground : th.muted)
        .when(Boolean(sec.space), (el) => el.cursor_pointer().hover((s) => s.bg(th.hover)).on_click(() => run("space.select", { id: sec.space.id })))
        .child(div().size(6).rounded(3).flex_none().bg(sec.color))
        .child(div().truncate().child(sec.label)).child(div().text_color(th.dim).flex_none().child(String(list.length))));
      for (const x of list) {
        // Busy crew first; three shown until unfolded.
        const kids = [...x.kids].sort((a, b) => (b.status === "working") - (a.status === "working"));
        const open = this.crewOpen?.has(x.c.address);
        rows.push(petRow(x), ...(open ? kids : kids.slice(0, 3)).map(kidRow));
        if (kids.length > 3) rows.push(more(x, open ? 0 : kids.length - 3));
      }
    }
    if (narrow()) return this.rail(pets, unread);
    return v_flex().id("root").size_full().bg(th.chrome)
      .child(h_flex().flex_none().h(30).px(8).gap(2).items_center().text_size(11.5)
        .child(div().text_color(th.foreground).font_semibold().child("Fleet"))
        .child(div().pl(4).text_color(th.dim).child(String(pets.length)))
        .child(div().flex_1())
        .when(unread.length > 0, (el) => el.child(h_flex().id("unread").h(18).px(6).mr(4).gap(4).flex_none().items_center().rounded(9).cursor_pointer()
          .bg(th.accent).text_color(th.accent_foreground).text_size(10.5).font_medium()
          .tooltip("Unread: finished or waiting while you weren't looking. Click for the next one.")
          .on_click(() => run("agent.focus", { terminal: unread[0].address }))
          .child(svg(`mods/menagerie/icons/${unread[0].status === "blocked" ? "asking" : "unread"}.svg`).size(11).text_color(th.accent_foreground))
          .child(String(unread.length))))
        .child(h_flex().flex_none().gap(1).p(1).rounded(5).border_1().border_color(th.border).text_size(11)
          .child(tab("state", "Status", this.petsBy !== "space", by("state")))
          .child(tab("space", "Space", this.petsBy === "space", by("space"))))
        // New space, as Herdr's own ⌘N.
        .child(h_flex().id("new-space").ml(4).size(20).flex_none().items_center().justify_center().rounded(5).cursor_pointer()
          .text_color(th.muted).hover((s) => s.bg(th.hover).text_color(th.foreground)).tooltip("New space (⌘N)")
          .on_click(() => run("space.new"))
          .child(svg("mods/menagerie/icons/plus.svg").size(13))))
      .child(v_flex().id("fleet").flex_1().overflow_y_scrollbar().pt(2)
        .when(rows.length === 0, (el) => el.child(div().p(12).text_size(11.5).text_color(th.dim).child("No pets at sea.")))
        .children(rows))
      ;
  }

  // The crew shown aboard a captain's ship: busy ones first, three at most.
  onDeck(kids) { return [...kids].sort((a, b) => (b.status === "working") - (a.status === "working")).slice(0, 3); }

  // Collapsed sidebar: the button to open it again, then each pet's face with its unread bubble.
  rail(pets, unread) {
    const th = theme();
    return v_flex().id("root").size_full().bg(th.chrome).items_center()
      .child(h_flex().id("expand").mt(4).size(28).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
        .text_color(th.muted).hover((s) => s.bg(th.hover).text_color(th.foreground)).tooltip("Open the sidebar")
        .on_click(() => expandSidebar())
        .child(svg("mods/menagerie/icons/sidebar.svg").size(15)))
      .when(unread.length > 0, (el) => el.child(h_flex().id("unread").mt(4).h(18).px(6).gap(3).flex_none().items_center().rounded(9).cursor_pointer()
        .bg(th.accent).text_color(th.accent_foreground).text_size(10.5).font_medium().tooltip("Next unread")
        .on_click(() => run("agent.focus", { terminal: unread[0].address }))
        .child(svg(`mods/menagerie/icons/${unread[0].status === "blocked" ? "asking" : "unread"}.svg`).size(11).text_color(th.accent_foreground))
        .child(String(unread.length))))
      .child(v_flex().id("fleet").flex_1().w_full().items_center().gap(4).pt(6).overflow_y_scrollbar()
        .children(pets.map(({ c, section }) => {
          const focusedNow = agents().find((a) => a.address === c.address)?.focused;
          return div().id(`rail-${c.address}`).relative().p(3).rounded(6).flex_none().cursor_pointer()
            .when(focusedNow, (el) => el.bg(th.selected)).hover((s) => s.bg(th.hover))
            .tooltip(`${c.pet.name} · ${c.title ?? ""}`)
            .on_click(() => run("agent.focus", { terminal: c.address }))
            .child(this.sprite(c.pet, section === "harbor" ? "done" : poseOf(c.status), 26))
            .when(c.status === "done" || c.status === "blocked", (el) => el.child(this.bubble(c.status, `rbubble-${c.address}`).absolute().top(-3).right(-5)));
        })));
  }

  // The dock (the sidebar's bottom) is the Hatchery: lay an egg, or pick one from the dropdown
  // and hatch it (groom an egg, set a groomed one sailing). Agents at sea are in the Pets tab above;
  // only the harbor's count is here, as it needs you.
  dock() {
    const th = theme();
    const of = (st) => this.tasks.filter((t) => st.includes(t.status));
    const board = () => run("layout.switch", { name: BOARD });
    const harbor = of(["harbor"]);
    // Ready to sail first, then eggs being groomed, then new eggs (newest first).
    const brood = [...of(["hatchery"]), ...of(["hatching"]), ...of(["nest"])];
    const sel = brood.find((t) => t.id === this.sel) ?? brood[0] ?? null;
    // On the rail: an egg with how many wait in the brood (and the harbor), opening the board.
    if (narrow()) return v_flex().id("root").size_full().bg(th.chrome).items_center().justify_center().gap(2)
      .child(v_flex().id("rail-brood").items_center().p(4).rounded(6).cursor_pointer().hover((s) => s.bg(th.hover))
        .tooltip(`Hatchery: ${brood.length} egg${brood.length === 1 ? "" : "s"}${harbor.length ? ` · ${harbor.length} in harbor` : ""} · open the board`)
        .on_click(() => board())
        .child(div().text_size(18).child("🐣"))
        .child(div().text_size(10.5).text_color(harbor.length ? th.done : th.dim).child(harbor.length ? `⚓ ${harbor.length}` : String(brood.length))));
    const label = (t) => (t.status === "nest" || t.status === "hatching" ? t.title : `${petFor(t).name} · ${t.title}`);
    const hatch = !sel ? null
      : this.busy[sel.id] ? this.btn("hatch", "…", () => {}, { tip: this.busy[sel.id] })
      : sel.status === "hatching" ? this.btn("hatch", "Chat 💬", (cx) => this.refine(sel, cx), { primary: true, tip: "Its groomer: add links, context, thoughts" })
      : sel.status === "hatchery" ? this.btn("hatch", "Set sail ▶", (cx) => this.launch(sel, cx), { primary: true, tip: "Worktree + new space + Claude with the brief" })
      : this.btn("hatch", "Refine 💬", (cx) => this.refine(sel, cx), { primary: true, tip: "Talk it through with a groomer" });
    const option = (t) => {
      const st = this.state(t);
      return h_flex().id(`opt-${t.id}`).w_full().gap(6).px(6).py(2).items_center().rounded(5).cursor_pointer()
        .when(t.id === sel?.id, (el) => el.bg(th.selected)).hover((s) => s.bg(th.hover))
        .on_click((_e, cx) => { this.sel = t.id; this.pickOpen = false; cx.notify(); })
        .child(this.petPic(t, st, 18))
        .child(div().flex_1().text_size(11.5).text_color(th.foreground).truncate().child(label(t)))
        .child(div().text_size(10).text_color(st.color).flex_none().child(t.status === "hatchery" ? "ready" : t.status === "hatching" ? "grooming" : "egg"));
    };
    const picker = h_flex().id("pick").flex_1().min_w(0).overflow_hidden().h(26).px(6).gap(6).items_center().rounded(6).cursor_pointer()
      .border_1().border_color(this.pickOpen ? th.accent : th.border).bg(th.surface)
      .when(brood.length === 0, (el) => el.opacity(0.5))
      .on_click((_e, cx) => { if (brood.length) { this.pickOpen = !this.pickOpen; cx.notify(); } })
      .when(Boolean(sel), (el) => el.child(this.petPic(sel, this.state(sel), 18)))
      .child(div().flex_1().text_size(11.5).text_color(sel ? th.foreground : th.dim).truncate().child(sel ? label(sel) : "No eggs yet"))
      .child(div().text_size(10).text_color(th.dim).child(this.pickOpen ? "▴" : "▾"));
    return v_flex().id("root").size_full().bg(th.chrome).px(8).pt(8).gap(6)
      .child(h_flex().gap(4).items_center().text_size(11)
        .child(div().text_size(12).font_semibold().text_color(th.foreground).child("🐣 Hatchery"))
        .child(div().pl(2).text_color(th.dim).child(String(brood.length)))
        .child(div().flex_1())
        .when(harbor.length > 0, (el) => el.child(h_flex().id("harbor").h(20).px(6).gap(4).items_center().rounded(5).cursor_pointer()
          .bg(th.done).text_color(th.accent_foreground).tooltip("PRs ready for your review").on_click(board)
          .child(`⚓ ${harbor.length}`)))
        .child(this.btn("new-egg", "＋", () => this.newEgg(), { tip: "New egg with details (⌘⇧E)" }))
        .child(this.btn("board", "Board ⤢", board, { tip: "The whole board (⌘⇧L)" })))
      .when(!this.pickOpen, (el) => el.child(Input.new(this.input).h(26).px(8).rounded(6).bg(th.raised).text_size(12).text_color(th.foreground)))
      .child(h_flex().w_full().gap(6).items_center().child(picker).when(Boolean(hatch), (el) => el.child(div().flex_none().child(hatch))))
      .when(!this.pickOpen && sel && this.briefing?.id === sel.id, (el) => el.child(this.briefEl(sel)))
      .when(this.pickOpen, (el) => el.child(v_flex().id("opts").flex_1().overflow_y_scrollbar().gap(1).pb(6).children(brood.map(option))))
      .when(!this.pickOpen && sel, (el) => el.child(div().px(2).text_size(10.5).text_color(this.state(sel).color).truncate().child(this.state(sel).text)));
  }
}
