// Rename what you're in (F2). An idle agent renames its own session (Claude Code /rename, Pi /name),
// so its title, the sidebar and its resume list all follow, and a name given to its tab is cleared
// so the session's shows. A working agent or a plain terminal names its tab; no terminal, the space.
// Enter saves (an empty name goes back to the default), Esc cancels.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { agents, spaces, focused, run, hc, props, closeOverlay, theme } from "herdr";

const SESSION_RENAME = { "claude-code": "/rename", pi: "/name" }; // agent app -> its rename command
const named = (s) => s && !/^\d+$/.test(s);

// What F2 acts on: the focused agent, terminal or space, and the name it shows now.
function target() {
  const f = focused();
  if (!f) return null;
  const space = spaces().find((s) => s.id === f.space);
  const tab = space?.tabs?.find((t) => t.id === f.tab);
  const agent = f.terminal ? agents().find((a) => a.address === f.terminal) : null;
  if (agent) {
    const cmd = agent.status !== "working" ? SESSION_RENAME[agent.app] : null;
    return { kind: cmd ? "session" : "tab", cmd, agent, tab, title: cmd ? `Rename ${agent.program?.name ?? "agent"} session` : "Rename tab",
      value: named(agent.tab_name) ? agent.tab_name : agent.title ?? "" };
  }
  if (f.terminal && tab) return { kind: "tab", tab, title: "Rename tab", value: named(tab.name) ? tab.name : "" };
  if (space) return { kind: "space", space, title: "Rename space", value: space.named ? space.name : "" };
  return null;
}

export default class Rename extends View {
  init(_p, _cx) {
    this.target = target();
    this.input = InputState.new({ placeholder: "Name (empty: the default)", value: this.target?.value ?? "" });
    this.input.set_selected_range({ start: 0, end: this.input.value().length });
    this.input.on("submit", () => this.save());
    this.input.focus();
  }

  close() { closeOverlay(props().overlay); }

  save() {
    const t = this.target, name = this.input.value().trim();
    this.close();
    if (!t) return;
    if (t.kind === "session") {
      if (name) hc(["send", t.agent.address, `${t.cmd} ${name}`]).catch(() => null);
      if (t.tab && named(t.tab.name)) run("tab.rename", { id: t.tab.id, name: "" });
    } else if (t.kind === "tab") run("tab.rename", { id: t.tab.id, name });
    else run("space.rename", { id: t.space.id, name });
  }

  render(_cx) {
    const th = theme();
    const t = this.target;
    const btn = (id, label, primary, action) => h_flex().id(id).h(30).px(14).items_center().rounded(8).cursor_pointer()
      .bg(primary ? th.solid : th.raised).text_color(primary ? th.solid_foreground : th.foreground).hover((s) => s.opacity(0.9))
      .on_click(action).child(label);
    return v_flex().id("menagerie-rename").size_full().p(18).gap(12).bg(th.popover).text_size(13)
      .on_key_down((ev, cx) => { if (ev.key === "escape") { cx.stop_propagation(); this.close(); } })
      .child(div().text_size(15).font_semibold().text_color(th.foreground).child(t?.title ?? "Nothing to rename"))
      .when(Boolean(t), (el) => el.child(Input.new(this.input).h(32).px(10).rounded(8).bg(th.raised).border_1().border_color(th.border).text_color(th.foreground)))
      .when(t?.kind === "tab" && Boolean(t.agent), (el) => el.child(div().text_size(11.5).text_color(th.muted).child("The agent is working, so this names its tab.")))
      .child(h_flex().justify_end().gap(8).text_size(12)
        .child(btn("cancel", "Cancel", false, () => this.close()))
        .when(Boolean(t), (el) => el.child(btn("save", "Rename", true, () => this.save()))));
  }
}
