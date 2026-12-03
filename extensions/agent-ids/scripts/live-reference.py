"""Independent reference for scripts/live-check.mjs.

Reads the saved Muxy state, the process list (ps) and the Claude session files.
It does not use the extension's collector. It prints only IDs, never a command
line or an environment value other than the Muxy session and server IDs.
"""
import ctypes
import json
import os
import re
import subprocess

UUID = re.compile(r"^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$", re.I)
HOME = os.path.expanduser("~")
STATE = os.path.join(HOME, "Library/Application Support/Muxy 2/desktop-state.json")
NOT_SCREEN = {"exec", "e", "app-server", "exec-server", "mcp", "mcp-server", "login", "logout", "review", "apply", "cloud", "update", "doctor"}


def ps(*columns, env=False):
    command = ["/bin/ps", "-ww", "-x"] + (["-E"] if env else []) + ["-o", ",".join(c + "=" for c in columns)]
    return subprocess.run(command, capture_output=True, text=True, errors="replace", check=True).stdout.splitlines()


def table(lines):
    out = {}
    for line in lines:
        pid, _, rest = line.strip().partition(" ")
        if pid.isdigit():
            out[int(pid)] = rest.strip()
    return out


def env_value(env, name):
    found = re.findall(r"(?:^| )%s=(\S+)" % name, env)
    return found[-1] if found else None


def exact_args(pid):
    """The argument list of a process, with its exact word boundaries (ps does not keep them)."""
    libc = ctypes.CDLL(None)
    mib = (ctypes.c_int * 3)(1, 49, pid)
    size = ctypes.c_size_t(1 << 20)
    buffer = ctypes.create_string_buffer(size.value)
    if libc.sysctl(mib, 3, buffer, ctypes.byref(size), None, 0) != 0:
        return None
    raw = buffer.raw[:size.value]
    count = int.from_bytes(raw[:4], "little")
    rest = raw[4:].split(b"\0", 1)[1].lstrip(b"\0")
    return [word.decode(errors="replace") for word in rest.split(b"\0")[:count]]


def codex_id(args):
    """(ID, True) if the command line clearly selects an ID or no ID, else (None, False)."""
    if not args:
        return None, False
    if "resume" not in args[1:]:
        return None, True
    if args[1] != "resume":
        return None, False
    words = args[2:]
    end = words.index("--") if "--" in words else len(words)
    options, rest = words[:end], words[end + 1:]
    if "--last" in options:
        return None, True
    if any(word.startswith("-") for word in options):
        return None, False
    values = options + rest
    if values and UUID.match(values[0]):
        return values[0].lower(), True
    return None, False


def terminals():
    """The terminal of each process that a Muxy server started: pid -> tty."""
    out = {}
    servers = {pid for pid, command in table(ps("pid", "comm")).items() if command.endswith("/muxy-server")}
    ttys = table(ps("pid", "tty"))
    for pid, parent in table(ps("pid", "ppid")).items():
        if int(parent) in servers and ttys.get(pid, "").startswith("tty"):
            out[pid] = ttys[pid]
    return out, ttys


def session_file_id(config, pid):
    try:
        with open(os.path.join(config, "sessions", "%d.json" % pid)) as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return None
    if data.get("pid") != pid or data.get("kind") != "interactive":
        return None
    return data.get("sessionId")


def main():
    with open(STATE) as handle:
        state = json.load(handle)
    panes = {}
    for project in state["projects"]:
        for tab in project["tabs"]:
            for pane in tab["panes"]:
                content = pane.get("content") or {}
                if content.get("type") == "terminal":
                    panes[pane["id"]] = {"tab": tab["id"], "session": str(content["session"]) if content.get("session") else None}

    parents = {pid: int(rest) for pid, rest in table(ps("pid", "ppid")).items()}
    plain = table(ps("pid", "command"))
    full = table(ps("pid", "command", env=True))
    shells, ttys = terminals()
    agents = {}
    for pid, command in plain.items():
        args = command.split()
        if not args or not full.get(pid, "").startswith(command):
            continue
        env = full[pid][len(command):]
        session = env_value(env, "MUXY_SESSION_ID")
        kind = os.path.basename(args[0])
        if not session or kind not in ("claude", "codex"):
            continue
        if ttys.get(pid) not in shells.values():
            continue
        if kind == "codex" and any(word in NOT_SCREEN for word in args[1:2]):
            continue
        config = env_value(env, "CLAUDE_CONFIG_DIR") or os.path.join(HOME, ".claude")
        agents[pid] = {"kind": kind, "session": session, "config": config, "args": args}

    def root(pid):
        top, current, seen = pid, parents.get(pid), set()
        while current and current not in seen:
            seen.add(current)
            if current in agents and agents[current]["kind"] == agents[pid]["kind"] and agents[current]["session"] == agents[pid]["session"]:
                top = current
            current = parents.get(current)
        return top

    groups = {}
    for pid in agents:
        groups.setdefault(root(pid), []).append(pid)
    result = {}
    for top, members in groups.items():
        agent = agents[top]
        entry = {"kind": agent["kind"], "pid": top, "id": None, "source": None}
        if agent["kind"] == "claude":
            ids = {i for i in (session_file_id(agents[m]["config"], m) for m in members) if i}
            entry["id"] = ids.pop() if len(ids) == 1 else None
            entry["source"] = "session file" if entry["id"] else None
            entry["sure"] = bool(entry["id"] or ids)
        elif agent["kind"] == "codex":
            entry["id"], entry["known"] = codex_id(exact_args(top))
            entry["source"] = "command line" if entry["id"] else None
            entry["sure"] = True
        result.setdefault(agent["session"], []).append(entry)
    # What the Muxy server sees. A Claude process without a session file counts only alone.
    output = subprocess.run(["muxy", "activity", "list", "--json"], capture_output=True, text=True, check=True).stdout
    seen = {item["session"]: item["provider"].lower() for item in json.loads(output)["agents"]}
    for session, entries in result.items():
        sure = [entry for entry in entries if entry.pop("sure")]
        entries = sure or entries
        result[session] = entries if any(entry["kind"] == seen.get(session) for entry in entries) else []
    print(json.dumps({"panes": panes, "agents": result}))


main()
