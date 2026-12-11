"""herd: the Menagerie task store, kept in an Obsidian Kanban board (~/2ndbrain/board.md).

A task's lane is its status; its card links a note (tasks/<id>.md) holding the rest: simple fields as
properties (JSON-encoded values, valid YAML), the request and brief as sections. Cards added by hand
in Obsidian are adopted as tasks on the next read. Shared by the Herdr board, Slack sync and agents.
"""
import fcntl, json, os, re, secrets, sys, tempfile, time
from contextlib import contextmanager

VAULT = os.path.expanduser(os.environ.get("MENAGERIE_VAULT", "~/2ndbrain"))
BOARD = os.path.join(VAULT, "board.md")
TASKS = os.path.join(VAULT, "tasks")
STATE = os.path.join(os.environ.get("XDG_DATA_HOME", os.path.expanduser("~/.local/share")), "menagerie")
SEEN = os.path.join(STATE, "seen-urls")  # every link a task was made from, kept after it's deleted
LANES = [("Inbox", "nest"), ("Needs Refinement", "hatching"), ("Ready", "hatchery"),
         ("In Progress", "sea"), ("Waiting", "harbor"), ("Done", "docked")]
STATUS = {lane.lower(): s for lane, s in LANES}
LANE = {s: lane for lane, s in LANES}
SECTIONS = [("Request", "body"), ("Brief", "brief")]
LINK = re.compile(r"\[\[tasks/(t[0-9a-f]+)(?:\|[^\]]*)?\]\]")
CARD = re.compile(r"^- \[[ xX]\] ")

USAGE = """herd add "title" [--body TEXT|-] [--source slack|manual] [--url URL] [--project NAME] [--folder DIR]
herd show ID            print the task as JSON
herd set ID k=v ...     set fields (v of "-" reads stdin; components=a,b,c; team=N; status moves its card)
herd ls [STATUS]        list tasks (id, status, title)
herd json               all tasks on the board as a JSON array
herd rm ID              take a task off the board (its note stays)
herd has-url URL        exit 0 if a task already links URL (Slack dedupe)
herd dir                print the vault folder
Statuses (lanes): nest (Inbox) -> hatching (Needs Refinement) -> hatchery (Ready) -> sea (In Progress)
  -> harbor (Waiting) -> docked (Done)"""


def die(msg, code=1):
    print(f"herd: {msg}", file=sys.stderr)
    sys.exit(code)


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def write(path, text):
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".herd.")
    with os.fdopen(fd, "w") as f:
        f.write(text)
    os.replace(tmp, path)


@contextmanager
def locked():
    os.makedirs(STATE, exist_ok=True)
    with open(os.path.join(STATE, "herd.lock"), "w") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        yield


# ---- board.md: lanes of cards ------------------------------------------------------------------

class Board:
    """The board as lines; a card is its "- [ ]" line plus the indented lines under it."""

    def __init__(self):
        try:
            self.text = open(BOARD).read()
        except FileNotFoundError:
            die(f"no board at {BOARD}")
        self.lines = self.text.split("\n")

    def lanes(self):
        """[(lane title, header index, end index)] up to the archive / settings."""
        out, cur = [], None
        for i, l in enumerate(self.lines):
            if l.startswith("## ") or l.strip() == "***" or l.startswith("%% kanban:settings"):
                if cur: out.append((cur[0], cur[1], i))
                cur = (l[3:].strip(), i) if l.startswith("## ") else None
                if not l.startswith("## "): break
        else:
            if cur: out.append((cur[0], cur[1], len(self.lines)))
        return out

    def cards(self):
        """[(lane, start, end, text)]: every card with its continuation lines."""
        out = []
        for lane, h, end in self.lanes():
            i = h + 1
            while i < end:
                if CARD.match(self.lines[i]):
                    j = i + 1
                    while j < end and self.lines[j].startswith(("  ", "\t")) and self.lines[j].strip():
                        j += 1
                    out.append((lane, i, j, "\n".join(self.lines[i:j])))
                    i = j
                else:
                    i += 1
        return out

    def find(self, tid):
        return next((c for c in self.cards() if (m := LINK.search(c[3])) and m.group(1) == tid), None)

    def put(self, block, status, at=None):
        """Insert a card block at the end of the status's lane (or replace lines [at])."""
        if at: del self.lines[at[0]:at[1]]
        lane = LANE[status]
        hit = next((x for x in self.lanes() if x[0].lower() == lane.lower()), None)
        if not hit:  # a missing lane goes before the archive / settings
            ends = [x[2] for x in self.lanes()]
            pos = ends[-1] if ends else len(self.lines)
            self.lines[pos:pos] = [f"## {lane}", "", ""]
            hit = next(x for x in self.lanes() if x[0] == lane)
        _, h, end = hit
        pos = end
        while pos > h + 1 and not self.lines[pos - 1].strip(): pos -= 1
        mark = "x" if status == "docked" else " "
        new = re.sub(r"^- \[[ xX]\] ", f"- [{mark}] ", block).split("\n")
        if pos == h + 1: new = [""] + new  # first card: a blank line under the lane title
        if pos >= len(self.lines) or self.lines[pos].strip(): new.append("")
        self.lines[pos:pos] = new

    def save(self):
        text = re.sub(r"\n{5,}", "\n\n\n\n", "\n".join(self.lines))  # at most 3 blank lines in a row
        if text != self.text:
            write(BOARD, text)
            self.text = text


def card_text(t):
    title = t["title"].replace("]", ")").replace("|", "/").replace("\n", " ")
    return f"- [ ] [[tasks/{t['id']}|{title}]]"


# ---- tasks/<id>.md: properties + sections ------------------------------------------------------

def note_path(tid):
    return os.path.join(TASKS, f"{tid}.md")


def read_note(tid):
    try:
        text = open(note_path(tid)).read()
    except FileNotFoundError:
        return None
    t, rest = {}, text
    m = re.match(r"^---\n(.*?)\n---\n?(.*)$", text, re.S)
    if m:
        rest = m.group(2)
        key = None
        for line in m.group(1).split("\n"):
            if key and re.match(r"^\s+- ", line):  # a YAML block list (as Obsidian writes them)
                t.setdefault(key, []).append(unquote(line.split("- ", 1)[1]))
                continue
            km = re.match(r"^([A-Za-z_][\w-]*):\s*(.*)$", line)
            if not km: continue
            key, v = km.group(1), km.group(2)
            t[key] = [] if v == "" else unquote(v)
    extra, name, buf = [], None, []

    def flush():
        body = "\n".join(buf).strip("\n")
        field = dict(SECTIONS).get(name)
        if field: t[field] = body
        elif name or body.strip(): extra.append((name, body))

    for line in rest.split("\n"):
        hm = re.match(r"^## (.+)$", line)
        if hm:
            flush(); name, buf = hm.group(1).strip(), []
        else:
            buf.append(line)
    flush()
    if extra: t["_extra"] = extra
    t["id"] = tid
    return t


def unquote(v):
    v = v.strip()
    try:
        return json.loads(v)
    except ValueError:
        return v[1:-1] if len(v) > 1 and v[0] == v[-1] == "'" else v


def write_note(t):
    os.makedirs(TASKS, exist_ok=True)
    skip = {"status", "_extra"} | {f for _, f in SECTIONS}
    props = "\n".join(f"{k}: {json.dumps(v, ensure_ascii=False)}" for k, v in t.items()
                      if k not in skip and v not in (None, "", []))
    parts = [f"---\n{props}\n---", ""]
    for name, field in SECTIONS:
        if t.get(field): parts += [f"## {name}", "", t[field].strip(), ""]
    for name, body in t.get("_extra", []):
        parts += ([f"## {name}", ""] if name else []) + [body.strip(), ""]
    write(note_path(t["id"]), "\n".join(parts))


def new_id():
    return "t" + time.strftime("%y%m%d") + secrets.token_hex(2)


# ---- the whole board ---------------------------------------------------------------------------

def urlkey(u):
    """A link's identity: no query or fragment, lowercase (Slack permalinks differ only in ?thread_ts…)."""
    return re.split(r"[?#]", u, maxsplit=1)[0].rstrip("/").lower()


def adopt(board, lane, start, end, text):
    """A card typed in Obsidian becomes a task: its first line the title, a link in it the url."""
    lines = text.split("\n")
    first = CARD.sub("", lines[0]).strip()
    url = (re.search(r"\((https?://[^)\s]+)\)", first) or re.search(r"(https?://\S+)", first) or [None, ""])[1]
    title = re.sub(r"\s*\(?\[[^\]]*\]\([^)]*\)\)?", "", first).strip() or first or "Untitled"
    status = STATUS.get(lane.lower(), "nest")
    if url and known(url):  # already on the board (e.g. both syncs saw it): drop the copy
        del board.lines[start:end]
        return
    t = {"id": new_id(), "title": title, "source": "slack" if "slack.com" in url else "obsidian", "url": url,
         "created": now(), "updated": now(),
         "body": "\n".join(l.strip().lstrip("-* ").strip() for l in lines[1:]).strip()}
    write_note(t)
    if url: remember(url)
    board.lines[start:end] = [card_text(t)] + lines[1:]


def tasks(board):
    """Every task on the board, adopting hand-made cards first."""
    for lane, s, e, text in reversed(board.cards()):
        if not LINK.search(text): adopt(board, lane, s, e, text)
    # A card ticked anywhere (Obsidian's checkbox) is done: it moves to Done.
    while (c := next((c for c in board.cards() if re.match(r"^- \[[xX]\]", c[3]) and STATUS.get(c[0].lower()) != "docked"), None)):
        board.put(c[3], "docked", at=(c[1], c[2]))
    board.save()
    out = []
    for lane, _, _, text in board.cards():
        t = read_note(LINK.search(text).group(1))
        if not t: continue
        t.pop("_extra", None)
        t["status"] = STATUS.get(lane.lower(), "nest")
        out.append(t)
    return out


def known(url):
    k = urlkey(url)
    for name in os.listdir(TASKS) if os.path.isdir(TASKS) else []:
        if name.endswith(".md"):
            t = read_note(name[:-3]) or {}
            if t.get("url") and urlkey(t["url"]) == k: return t["id"]
    try:
        return k in open(SEEN).read().split("\n") and "seen"
    except FileNotFoundError:
        return None


def remember(url):
    os.makedirs(STATE, exist_ok=True)
    with open(SEEN, "a") as f: f.write(urlkey(url) + "\n")


def get(tid):
    t = read_note(tid)
    if not t: die(f"no task {tid}")
    return t


def main(argv):
    cmd, args = (argv[0] if argv else ""), argv[1:]
    if cmd == "add":
        if not args: die("title required", 2)
        t = {"title": args[0], "body": "", "source": "manual", "url": "", "project": "", "folder": ""}
        i = 1
        while i < len(args):
            flag = args[i]
            if flag not in ("--body", "--source", "--url", "--project", "--folder") or i + 1 >= len(args):
                die(f"unknown flag {flag}", 2)
            v = args[i + 1]
            t[flag[2:]] = sys.stdin.read() if flag == "--body" and v == "-" else v
            i += 2
        with locked():
            if t["url"] and (have := known(t["url"])):
                print(f"herd: already tracked{'' if have == 'seen' else ' as ' + have}: {t['url']}", file=sys.stderr)
                print("" if have == "seen" else have)
                return
            t = {"id": new_id(), **t, "created": now(), "updated": now()}
            board = Board()
            write_note(t)
            board.put(card_text(t), "nest")
            board.save()
            if t["url"]: remember(t["url"])
        print(t["id"])
    elif cmd == "show":
        tid = args[0] if args else die("id required", 2)
        with locked():
            board = Board()
            t = get(tid)
            c = board.find(tid)
        t.pop("_extra", None)
        t["status"] = STATUS.get(c[0].lower(), "nest") if c else "off-board"
        print(json.dumps(t, indent=2, ensure_ascii=False))
    elif cmd == "set":
        tid = args[0] if args else die("id required", 2)
        with locked():
            board, t = Board(), get(tid)
            status = None
            for kv in args[1:]:
                k, _, v = kv.partition("=")
                if v == "-": v = sys.stdin.read()
                if k == "components": t[k] = [x.strip() for x in v.split(",") if x.strip()]
                elif k == "team": t[k] = int(v)
                elif k == "status":
                    if v not in LANE: die(f"unknown status {v}", 2)
                    status = v
                elif k == "id": die("can't change id", 2)
                else: t[k] = v
            t["updated"] = now()
            write_note(t)
            c = board.find(tid)
            if c and LINK.search(c[3]):  # keep the card's title in step with the task's
                block = re.sub(r"^- \[[ xX]\] \[\[tasks/[^\]]*\]\]", card_text(t), c[3], count=1)
                board.put(block, status or STATUS.get(c[0].lower(), "nest"), at=(c[1], c[2]))
            elif status:
                board.put(card_text(t), status)
            board.save()
    elif cmd == "ls":
        with locked(): ts = tasks(Board())
        for t in ts:
            if not args or t["status"] == args[0]: print(f"{t['id']}\t{t['status']}\t{t['title']}")
    elif cmd == "json":
        with locked(): ts = tasks(Board())
        print(json.dumps(ts, ensure_ascii=False))
    elif cmd == "rm":
        tid = args[0] if args else die("id required", 2)
        with locked():
            board = Board()
            c = board.find(tid)
            if c:
                del board.lines[c[1]:c[2]]
                board.save()
    elif cmd == "has-url":
        if not args: die("url required", 2)
        with locked(): sys.exit(0 if known(args[0]) else 1)
    elif cmd == "dir":
        print(VAULT)
    elif cmd in ("", "-h", "--help", "help"):
        print(USAGE)
    else:
        print(f"herd: unknown command {cmd}\n{USAGE}", file=sys.stderr)
        sys.exit(2)


if __name__ == "__main__":
    main(sys.argv[1:])
