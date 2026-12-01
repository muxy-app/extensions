// Polls Vagrant machines, shows a running count in the status bar and
// notifies when a machine changes state.
const LIST = String.raw`vagrant global-status 2>/dev/null | awk 'NR>2 && $1 ~ /^[0-9a-f]+$/ { d=$0; sub(/^[^\/]*/,"",d); sub(/[ \t]+$/,"",d); printf "%s\t%s\t%s\t%s\t%s\n",$1,$2,$3,$4,d }' | while IFS="$(printf '\t')" read -r id name prov st dir; do u=$(cat "$dir/.vagrant/machines/$name/$prov/id" 2>/dev/null); live=""; [ -n "$u" ] && live=$(VBoxManage showvminfo "$u" --machinereadable 2>/dev/null | sed -n 's/^VMState="\(.*\)"$/\1/p'); [ -z "$live" ] && live="$st"; printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$id" "$name" "$prov" "$live" "$dir" "$u"; done`;

let previous = null;

function machines() {
  const result = muxy.exec({ shell: LIST }, { timeoutMs: 60000 });
  if (result.exitCode !== 0) throw new Error((result.stderr || "vagrant failed").trim());
  return result.stdout.split("\n").filter(Boolean).map(line => {
    const [id, name, provider, state, dir] = line.split("\t");
    return { id, name, provider, state, dir };
  });
}

function refresh() {
  try {
    const list = machines();
    const running = list.filter(m => m.state === "running").length;
    muxy.statusbar.set({ id: "running", text: running + "/" + list.length + " up" });
    if (previous && muxy.settings.get("notifyChanges") !== false) {
      for (const m of list) {
        const before = previous[m.id];
        if (before && before !== m.state && (before === "running" || m.state === "running")) {
          muxy.notifications.notify({ title: "Vagrant: " + m.name, body: before + " → " + m.state + " (" + m.dir + ")" });
        }
      }
    }
    previous = Object.fromEntries(list.map(m => [m.id, m.state]));
  } catch (error) {
    muxy.statusbar.set({ id: "running", text: "Vagrant ?" });
    console.error(String(error));
  }
}

refresh();
setInterval(refresh, 15000);
