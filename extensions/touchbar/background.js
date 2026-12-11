// Muxy Touch Bar background script.
//
// The Touch Bar is native AppKit, which an extension's JavaScript can't reach,
// so this script compiles and starts a small helper, helper/touchbar.swift,
// that draws the bar and reads agent status from the muxy command line tool.
//
// Every call runs the same fixed shell script, LAUNCH_SCRIPT, so Muxy asks
// once and can remember the answer. TOUCHBAR_ACTION picks what it does:
// start (rebuild if the source changed, then restart the helper), show (open
// the full bar), stop, or titles (save terminal titles for the helper).

const LAUNCH_SCRIPT = `set -e
dir="$HOME/Library/Caches/muxy-touchbar"
pidfile="$dir/helper.pid"
mkdir -p "$dir"
running_pid() {
  [ -f "$pidfile" ] || return 1
  pid="$(cat "$pidfile")"
  case "$(ps -p "$pid" -o comm= 2> /dev/null)" in *muxy-touchbar-*) echo "$pid" ;; *) return 1 ;; esac
}
case "$TOUCHBAR_ACTION" in
  show)
    pid="$(running_pid)" || { echo "The helper isn't running." >&2; exit 3; }
    kill -USR1 "$pid"; echo "shown"; exit 0 ;;
  stop)
    if pid="$(running_pid)"; then kill "$pid"; fi
    rm -f "$pidfile"; echo "stopped"; exit 0 ;;
  titles)
    printf '%s' "$TOUCHBAR_TITLES" > "$dir/titles.json.partial"
    mv "$dir/titles.json.partial" "$dir/titles.json"; exit 0 ;;
esac
cli="$(command -v muxy || true)"
[ -x "$cli" ] || cli="/Applications/Muxy.app/Contents/MacOS/muxy"
folder="$("$cli" extension status "$MUXY_EXTENSION_ID" --json | plutil -extract path raw -o - -)"
src="$folder/helper/touchbar.swift"
[ -f "$src" ] || { echo "Can't find $src" >&2; exit 1; }
version="$(shasum -a 256 "$src" | cut -c1-12)"
bin="$dir/muxy-touchbar-$version"
if [ ! -x "$bin" ]; then
  if ! xcrun swiftc -O -suppress-warnings "$src" -o "$bin.partial" 2> "$dir/build.log"; then
    tail -n 20 "$dir/build.log" >&2
    exit 1
  fi
  mv "$bin.partial" "$bin"
  find "$dir" -maxdepth 1 -name 'muxy-touchbar-*' ! -name "muxy-touchbar-$version" -delete
fi
if pid="$(running_pid)"; then
  kill "$pid"
  n=0; while kill -0 "$pid" 2> /dev/null && [ $n -lt 40 ]; do sleep 0.05; n=$((n + 1)); done
fi
log="$dir/helper.log"
ready="$dir/helper.ready"
if [ -f "$log" ] && [ "$(wc -c < "$log")" -gt 500000 ]; then : > "$log"; fi
rm -f "$ready"
nohup "$bin" --cli "$cli" --extension "$MUXY_EXTENSION_ID" --ready-file "$ready" \\
  --show-idle "$TOUCHBAR_SHOW_IDLE" --pop "$TOUCHBAR_POP" --collapse-after "$TOUCHBAR_COLLAPSE_AFTER" \\
  < /dev/null >> "$log" 2>&1 &
# Muxy ends this script's process group when it exits, so wait until the
# helper has moved to a session of its own.
n=0
until [ -s "$ready" ]; do
  n=$((n + 1))
  if [ $n -ge 200 ]; then echo "The helper didn't start. Its log is $log" >&2; tail -n 5 "$log" >&2; exit 1; fi
  sleep 0.05
done
cat "$ready" > "$pidfile"
rm -f "$ready"
echo "started $bin"`;

function setting(key, fallback) {
  try {
    const value = muxy.settings.get(key);
    return value === null || value === undefined ? fallback : value;
  } catch (error) {
    console.warn("settings", key, error.message || error);
    return fallback;
  }
}

function helper(action, extra = {}) {
  const env = {
    ...extra,
    TOUCHBAR_ACTION: action,
    TOUCHBAR_SHOW_IDLE: setting("showIdle", true) ? "1" : "0",
    TOUCHBAR_POP: setting("popOnAttention", false) ? "1" : "0",
    TOUCHBAR_COLLAPSE_AFTER: String(setting("collapseAfter", 10)),
  };
  let result;
  try {
    // The first start compiles the helper, which takes a few seconds.
    result = muxy.exec({ shell: LAUNCH_SCRIPT, env, timeoutMs: 180000 });
  } catch (error) {
    console.error(`Muxy didn't run the helper (${action}): ${error.message || error}`);
    return false;
  }
  const output = (result.stdout || "").trim();
  if (result.exitCode !== 0) {
    console.error(`helper ${action} failed (exit ${result.exitCode}): ${(result.stderr || output).trim().slice(-1500)}`);
    return false;
  }
  if (output) console.log(output);
  return true;
}

// Terminal titles, live. The app saves its own copy only now and then, so a
// renamed agent would keep its old name on the Touch Bar for minutes.
// tab.updated carries a terminal tab's pane and its title as shown; the helper
// matches panes to sessions.
const TITLE_LIMIT = 300;
const titles = {};
let titlesTimer = null;

function saveTitlesSoon() {
  if (titlesTimer) clearTimeout(titlesTimer);
  titlesTimer = setTimeout(() => {
    titlesTimer = null;
    helper("titles", { TOUCHBAR_TITLES: JSON.stringify(titles) });
  }, 1000);
}

muxy.events.subscribe("tab.updated", (tab) => {
  if (tab.kind !== "terminal" || !tab.paneID || typeof tab.title !== "string") return;
  const title = tab.title.slice(0, 200);
  if (titles[tab.paneID] === title) return;
  titles[tab.paneID] = title;
  const panes = Object.keys(titles);
  if (panes.length > TITLE_LIMIT) delete titles[panes[0]];
  saveTitlesSoon();
});

muxy.events.subscribe("tab.closed", (tab) => {
  if (tab.paneID && tab.paneID in titles) {
    delete titles[tab.paneID];
    saveTitlesSoon();
  }
});

let restartTimer = null;
function restartSoon() {
  // Settings arrive one key at a time; restart once for a burst of them.
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = setTimeout(() => { restartTimer = null; helper("start"); }, 400);
}

muxy.events.subscribe("settings.changed", restartSoon);
muxy.events.subscribe("command.restart", () => helper("start"));
muxy.events.subscribe("command.show", () => {
  if (!helper("show") && helper("start")) setTimeout(() => helper("show"), 1500);
});

helper("start");
