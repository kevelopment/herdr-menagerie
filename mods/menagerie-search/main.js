// Menagerie search (⌘K): jump to an agent or a space by name. Agents first, the ones you were in
// most recently on top (shared "menagerie.recent", kept by Menagerie's dock), then spaces.
// Type to filter, ↑/↓ to move, Enter to go, Esc to close.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { agents, spaces, shared, run, props, closeOverlay, theme } from "herdr";

const named = (s) => s && !/^\d+$/.test(s);

function entries() {
  const recent = shared("menagerie.recent") ?? [];
  const rank = (a) => { const i = recent.indexOf(a.address); return i < 0 ? Infinity : i; };
  const ags = agents().slice().sort((a, b) => rank(a) - rank(b) || a.seq - b.seq).map((a) => ({
    kind: "agent", key: `a:${a.address}`, name: named(a.tab_name) ? a.tab_name : a.title || a.program?.name || a.address,
    detail: `${a.program?.name ?? "agent"} · ${a.space_name}`, status: a.status, icon: a.program?.icon,
    go: () => run("agent.focus", { terminal: a.address }),
  }));
  const sps = spaces().map((s) => ({
    kind: "space", key: `s:${s.id}`, name: s.name, detail: [s.branch, s.machine].filter(Boolean).join(" · ") || s.folder,
    status: s.status, go: () => run("space.select", { id: s.id }),
  }));
  return [...ags, ...sps];
}

// Every word typed must appear in the name or detail.
const matches = (e, words) => words.every((w) => `${e.name} ${e.detail}`.toLowerCase().includes(w));

export default class Search extends View {
  init(_p, cx) {
    this.sel = 0;
    this.input = InputState.new({ placeholder: "Go to an agent or a space…" });
    this.input.on("change", (_e, cx) => { this.sel = 0; cx.notify(); });
    this.input.on("submit", () => this.go(this.shown()[this.sel]));
    this.input.focus();
  }

  shown() {
    const words = this.input.value().toLowerCase().split(/\s+/).filter(Boolean);
    return entries().filter((e) => matches(e, words));
  }

  close() { closeOverlay(props().overlay); }

  go(e) {
    if (!e) return;
    this.close();
    e.go();
  }

  render(cx) {
    const t = theme();
    const list = this.shown();
    this.sel = Math.min(this.sel, Math.max(0, list.length - 1));
    const row = (e, i) => h_flex().id(e.key).h(36).px(10).gap(10).flex_none().items_center().rounded(6).cursor_pointer()
      .bg(i === this.sel ? t.selected : t.popover).hover((s) => s.bg(i === this.sel ? t.selected : t.hover))
      .on_click(() => this.go(e))
      .child(div().size(7).flex_none().rounded_full().bg(t[e.status] ?? t.idle ?? t.muted))
      .child(svg(e.icon ?? (e.kind === "space" ? "mods/files/folder.svg" : "mods/files/file.svg")).size(14).flex_none().text_color(t.muted))
      .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground).child(e.name))
      .child(div().max_w(260).truncate().text_size(11.5).text_color(t.muted).child(e.detail));
    const section = (label) => div().px(10).pt(8).pb(4).text_size(10.5).text_color(t.dim).child(label.toUpperCase());
    const agentRows = list.filter((e) => e.kind === "agent"), spaceRows = list.filter((e) => e.kind === "space");
    return v_flex().id("menagerie-search").size_full().bg(t.popover).text_size(13)
      .on_key_down((ev, cx) => {
        if (ev.key === "escape") this.close();
        else if (ev.key === "down") { this.sel = Math.min(this.sel + 1, list.length - 1); cx.notify(); }
        else if (ev.key === "up") { this.sel = Math.max(this.sel - 1, 0); cx.notify(); }
        else return;
        cx.stop_propagation();
      })
      .child(div().p(10).border_b_1().border_color(t.border)
        .child(Input.new(this.input).h(32).px(10).rounded(8).bg(t.raised).text_size(14).text_color(t.foreground)))
      .child(v_flex().id("results").flex_1().min_h(0).p(6).overflow_y_scrollbar()
        .when(!list.length, (el) => el.child(div().p(12).text_color(t.muted).child("Nothing matches.")))
        .when(agentRows.length > 0, (el) => el.child(section("Agents")).children(agentRows.map((e) => row(e, list.indexOf(e)))))
        .when(spaceRows.length > 0, (el) => el.child(section("Spaces")).children(spaceRows.map((e) => row(e, list.indexOf(e))))));
  }
}
