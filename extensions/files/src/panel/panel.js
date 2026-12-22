import { take_early } from "@/panel/startup";
import { TreeModel, entry_from_host } from "@/panel/model";
import { GitStatus } from "@/panel/git";
import { VirtualList } from "@/panel/virtual-list";
import { InlineInput } from "@/panel/inline-input";
import { close_menu, menu_open, open_menu } from "@/panel/menu";
import { cls, h, icon_svg } from "@/shared/dom";
import {
  ancestors_of,
  basename,
  changed_rel,
  depth_of,
  dir_path,
  in_tree_order,
  is_within,
  parent_of,
  split_name,
  strip_slash,
  terminal_dir,
} from "@/shared/paths";
import { stroke_icon } from "@/shared/icons";
import { current_remote, detect_remote, fs, list_panes, set_remote, shq } from "@/shared/remote";
import {
  STROKE,
  active_theme_id,
  list_themes,
  load_theme,
  remove_themes,
  set_active_theme,
  watch_active_theme,
  watch_revision,
} from "@/shared/icon-themes/index";
import { IconResolver } from "@/shared/icon-themes/resolve";
import { ACTIVE_KEY, announce_move, keep_editor, open_file, open_file_beside, project_root } from "@/shared/editors";
import { alert_error, confirm_action, copy_text, error_message, open_externally, reveal_in_finder, toast } from "@/shared/actions";
import { read_json, remove_key, watch_key, write_json, write_string } from "@/shared/prefs";

const ROW_HEIGHT = 24;
const MEMORY_PREFIX = "muxy.files.tree:";
const POINTER_KEY = "muxy.files.pointer-over-panel";
const MAX_REMEMBERED = 500;
const LIST_CONCURRENCY = 6;
const EVENT_FLUSH_MS = 40;
const REMOTE_POLL_MS = 2500;
const REMOTE_REFRESH_MS = 6000;
const SPRING_LOAD_MS = 650;
const TYPEAHEAD_RESET_MS = 700;
const FOLLOW_SETTING = "followTerminal";
const SPLIT_SETTINGS = ["openInSplit", "splitBelow"];
const FOLLOW_DELAY_MS = 60;

const GIT_LABEL = { M: "Modified", R: "Renamed", A: "Added", "?": "Untracked", D: "Deleted" };
const GIT_BADGE = { M: "M", R: "R", A: "A", "?": "U", D: "D" };
const GIT_CLASS = { M: "git-modified", R: "git-modified", A: "git-added", "?": "git-added", D: "git-deleted" };

const CHEVRON = [{ d: "M9 6l6 6-6 6" }];

function limiter(max) {
  let running = 0;
  const queue = [];
  const next = () => {
    if (running >= max || queue.length === 0) return;
    running += 1;
    const { task, resolve, reject } = queue.shift();
    task().then(resolve, reject).finally(() => {
      running -= 1;
      next();
    });
  };
  return (task) =>
    new Promise((resolve, reject) => {
      queue.push({ task, resolve, reject });
      next();
    });
}

function validate_name(name) {
  if (!name) return "A name is required.";
  if (name === "." || name === "..") return `“${name}” is reserved.`;
  if (name.includes("/") || name.includes("\0")) return "Names can’t contain “/”.";
  return null;
}

export class FilesPanel {
  constructor(root) {
    this.host = root;
    this.model = new TreeModel();
    this.git = new GitStatus(() => this.onGitChange());
    this.limit = limiter(LIST_CONCURRENCY);
    this.loads = new Map();
    this.stale = new Set();
    this.root = null;
    // The SSH host the focused terminal is on, or null for the project itself.
    this.remote = null;
    this.remoteKey = "local";
    this.remoteTimer = 0;
    this.generation = 0;
    this.status = "loading";
    this.error = null;

    this.selection = new Set();
    this.cursor = null;
    this.anchor = null;
    this.pendingSelect = null;

    this.filter = false;
    this.filterCollapsed = new Set();

    // With "Follow the terminal's folder" on, the tree starts at `base`, the
    // focused terminal's folder inside the project ("" is the project root).
    this.base = "";
    this.baseDepth = 0;
    this.follow = false;
    this.outside = false;
    this.followKey = null;
    this.pausedKey = null;
    this.followTimer = 0;
    this.followToken = 0;
    this.followMissed = false;
    this.splitEdge = null;
    this.iconTheme = active_theme_id();
    this.iconResolver = null;
    this.iconUris = new Map();
    this.iconVersion = 0;
    this.iconToken = 0;

    this.editing = null;
    this.drag = null;
    this.drop = null;
    this.springTimer = 0;
    this.typeahead = { text: "", timer: 0 };

    this.pendingDirs = new Set();
    this.pendingAll = false;
    this.missedChanges = [];
    this.flushTimer = 0;
    this.memoryTimer = 0;
    this.rowsFrame = 0;
    this.disposers = [];
  }

  // ---- Lifecycle -------------------------------------------------------------

  start() {
    this.filterBar = h("div", { class: "filter-bar", hidden: true });
    this.baseBar = h("div", { class: "filter-bar base-bar", hidden: true });
    this.canvas = h("div", { class: "tree-canvas" });
    this.placeholder = h("div", { class: "tree-placeholder", hidden: true });
    this.scroller = h("div", {
      class: "tree",
      role: "tree",
      tabindex: "0",
      "aria-label": "Files",
      "aria-multiselectable": "true",
    });
    this.scroller.append(this.canvas, this.placeholder);
    this.host.replaceChildren(h("div", { class: "files" }, this.baseBar, this.filterBar, this.scroller));

    this.list = new VirtualList(this.scroller, this.canvas, {
      rowHeight: ROW_HEIGHT,
      idPrefix: "row-",
      key: (entry) => entry.path,
      signature: (entry) => this.signature(entry),
      create: () => this.createRow(),
      update: (el, entry) => this.updateRow(el, entry),
      release: (el) => {
        // Pooled rows keep no identity, so selectors never match a hidden row.
        delete el.dataset.path;
        el._item = null;
      },
    });

    this.bindPointer();
    this.bindKeyboard();
    this.bindDrag();

    const on = (target, type, fn, opts) => {
      target.addEventListener(type, fn, opts);
      this.disposers.push(() => target.removeEventListener(type, fn, opts));
    };
    on(window, "focus", () => this.focusTree());
    on(document, "contextmenu", (event) => {
      if (!event.target.closest?.(".inline-input-wrap")) event.preventDefault();
    });
    on(document, "mousemove", () => this.setPointerOver(true));
    on(document.documentElement, "mouseleave", () => this.setPointerOver(false));
    on(window, "pagehide", () => this.setPointerOver(false));

    const sub = (name, fn) => this.disposers.push(muxy.events.subscribe(name, fn));
    sub("file.changed", (payload) => this.onFileChanged(payload));
    sub("project.switched", () => void this.followRemote({ force: true }));
    sub("worktree.switched", () => void this.followRemote({ force: true }));
    for (const name of ["pane.created", "pane.closed"]) sub(name, () => this.scheduleRemote());
    // Terminal titles change when the shell prompts, which isn't always an event.
    this.remoteTimer = setInterval(() => void this.followRemote(), REMOTE_POLL_MS);
    sub("panel.opened", (payload) => {
      if ((payload?.panelID ?? payload?.panelId ?? payload?.id) !== "files") return;
      requestAnimationFrame(() => this.focusTree());
      this.scheduleFollow();
    });
    sub("command.files-toggle-dirty-filter", () => void this.toggleFilter());
    sub("command.files-select-icon-theme", () => void this.openThemeMenu());
    sub("command.files-collapse-all", () => this.collapseAll());
    sub("command.files-locate", () => void this.locate());
    for (const name of ["tab.focused", "tab.updated", "pane.focused"]) {
      sub(name, () => {
        this.scheduleFollow();
        this.scheduleRemote();
      });
    }
    sub("settings.changed", (payload) => {
      if (SPLIT_SETTINGS.includes(payload?.key)) this.splitEdge = null;
      if (payload?.key !== FOLLOW_SETTING) return;
      void this.readFollowSetting().then(() => this.status === "ready" && this.syncFollow());
    });
    this.disposers.push(
      muxy.onFocus?.((focused) => focused && this.focusTree()) ?? (() => {}),
      watch_active_theme((id) => void this.applyIconTheme(id)),
      watch_revision(() => void this.applyIconTheme(active_theme_id())),
      muxy.onThemeChange?.(() => {
        this.iconResolver?.setScheme(this.colorScheme());
        this.refreshIcons();
      }) ?? (() => {}),
      watch_key(ACTIVE_KEY, () => this.onActiveEditor()),
    );

    void this.applyIconTheme(this.iconTheme);
    // Last: the subscriptions above take over from the ones the page made.
    void this.followRemote({ force: true, early: take_early() });
  }

  dispose() {
    close_menu();
    this.cancelEdit();
    this.git.dispose();
    this.list.dispose();
    for (const dispose of this.disposers) dispose?.();
    this.disposers = [];
    clearInterval(this.remoteTimer);
    clearTimeout(this.remoteDebounce);
    clearTimeout(this.flushTimer);
    clearTimeout(this.memoryTimer);
    clearTimeout(this.springTimer);
    clearTimeout(this.typeahead.timer);
    clearTimeout(this.followTimer);
    if (this.rowsFrame) cancelAnimationFrame(this.rowsFrame);
    this.setPointerOver(false);
  }

  scheduleRemote() {
    clearTimeout(this.remoteDebounce);
    this.remoteDebounce = setTimeout(() => void this.followRemote(), 150);
  }

  /**
   * Points the tree at where the focused terminal is: the project folder, or
   * the folder it has reached over SSH. Reloads only when that changed.
   */
  async followRemote({ force = false, early = null } = {}) {
    if (this.probing) {
      this.probeAgain = this.probeAgain || force;
      return;
    }
    this.probing = true;
    let remote = null;
    let problem = null;
    const panes = early?.panes ?? list_panes();
    try {
      remote = await detect_remote(panes, early?.hostname);
    } catch (err) {
      problem = err;
    }
    this.probing = false;
    // A failed probe keeps the current view rather than flipping back to local.
    if (problem && !force) return;
    const key = problem ? "local" : remote ? remote.key : "local";
    const again = this.probeAgain;
    this.probeAgain = false;
    if (force || key !== this.remoteKey) {
      this.remoteKey = key;
      this.remote = remote;
      set_remote(remote);
      // The early listing and status are the project's own, not the SSH host's.
      await this.reload({ panes, early: remote ? null : early });
      if (problem) {
        this.status = "error";
        this.error = error_message(problem);
        this.refreshRows();
      }
    } else if (remote && Date.now() - (this.remoteRefreshed ?? 0) > REMOTE_REFRESH_MS) {
      this.remoteRefreshed = Date.now();
      this.pendingAll = true;
      this.git.schedule();
      if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flushChanges(), EVENT_FLUSH_MS);
    }
    if (again) void this.followRemote({ force: true });
  }

  /** Loads the current project from scratch (start, project or worktree switch). */
  async reload({ panes = null, early = null } = {}) {
    const generation = ++this.generation;
    close_menu();
    this.cancelEdit();
    this.git.reset();
    this.model.reset();
    this.loads.clear();
    this.stale.clear();
    this.pendingDirs.clear();
    this.pendingAll = false;
    this.missedChanges = [];
    this.selection = new Set();
    this.cursor = this.anchor = null;
    this.filterCollapsed.clear();
    this.status = "loading";
    this.root = null;
    clearTimeout(this.followTimer);
    this.setBase("");
    this.outside = false;
    this.followKey = this.pausedKey = null;
    this.refreshRows();

    const rootPromise = project_root({ fresh: true, request: early?.root });
    const followSetting = this.readFollowSetting(early?.follow);
    const listing = this.list_dir("", early?.listing).then(
      (entries) => ({ entries }),
      (error) => ({ error }),
    );
    void this.git.refresh(early?.git);
    const listed = panes ?? list_panes();
    // Listings beyond the root need only its path, so they don't wait for it.
    const memory = rootPromise.then((root) => (generation === this.generation ? this.loadRemembered(root) : null));
    void Promise.all([rootPromise, followSetting, listed]).then(([root, , found]) => {
      const dir = this.follow && !this.remote ? terminal_dir(found, root)?.dir : null;
      if (dir && generation === this.generation) void this.load(dir);
    }, () => undefined);

    const root = await rootPromise;
    const result = await listing;
    if (generation !== this.generation) return;
    this.root = root;
    if (result.error) {
      this.status = "error";
      this.error = error_message(result.error);
      this.refreshRows();
      return;
    }
    this.model.setChildren("", result.entries);
    await followSetting;
    await this.syncFollow({ render: false, panes: listed });
    if (generation !== this.generation) return;
    this.status = "ready";
    this.refreshRows();
    this.focusTree({ initial: true });
    if (this.followMissed) this.scheduleFollow();
    void this.readSplitEdge();

    const remembered = await memory;
    if (generation !== this.generation) return;
    await this.restoreMemory(generation, remembered);
    if (generation !== this.generation) return;
    for (const payload of this.missedChanges.splice(0)) this.onFileChanged(payload);
    if (this.filter) await this.loadChanged();
    this.onActiveEditor({ center: true });
  }

  /** Starts listing the folders that were open in the project at `root`. */
  loadRemembered(root) {
    const memory = root ? read_json(MEMORY_PREFIX + root) : null;
    const expanded = Array.isArray(memory?.expanded) ? memory.expanded.filter((p) => typeof p === "string" && p.endsWith("/")) : [];
    // Every folder that will be on screen is listed at once (bounded by the
    // limiter) instead of level by level, so restoring costs ~one round trip.
    // Open folders inside collapsed ones load when they come into view.
    const remembered = new Set(expanded);
    // From the top of the tree down, so the first screen fills in first.
    const visible = in_tree_order(expanded.filter((dir) => ancestors_of(dir).every((a) => remembered.has(a))));
    const loads = Promise.all(visible.map((dir) => this.load(dir).then((changed) => {
      if (changed && this.model.expanded.has(dir)) this.requestRows();
      return this.model.isLoaded(dir);
    })));
    return { memory, expanded, visible, loads };
  }

  async restoreMemory(generation, { memory, expanded, visible, loads }) {
    for (const dir of expanded) this.model.expanded.add(dir);
    this.refreshRows();
    const loaded = await loads;
    if (generation !== this.generation) return;
    // Collapsed again while they were loading, they stay out of `expanded`.
    visible.forEach((dir, i) => loaded[i] || this.model.expanded.delete(dir));
    const selected = typeof memory?.selected === "string" ? memory.selected : null;
    if (selected && !this.cursor) {
      this.cursor = this.anchor = selected;
      this.selection = new Set([selected]);
    }
    this.refreshRows();
    if (selected && this.model.indexOf(selected) !== -1 && !this.revealedActive) {
      this.list.scrollToIndex(this.model.indexOf(selected), { center: true });
    }
  }

  saveMemory() {
    if (!this.root) return;
    clearTimeout(this.memoryTimer);
    const key = MEMORY_PREFIX + this.root;
    this.memoryTimer = setTimeout(() => {
      write_json(key, { expanded: [...this.model.expanded].slice(-MAX_REMEMBERED), selected: this.cursor });
    }, 250);
  }

  // ---- Loading -----------------------------------------------------------------

  /** Lists `dir`, or takes over a `request` for it that was already made. */
  list_dir(dir, request = null) {
    let pending = this.loads.get(dir);
    if (!pending) {
      pending = this.limit(() => request ?? fs.list(strip_slash(dir)))
        .then((items) => items.map((item) => entry_from_host(item, dir)))
        .finally(() => this.loads.delete(dir));
      this.loads.set(dir, pending);
    }
    return pending;
  }

  /** Lists `dir` into the model. Resolves true when the visible tree changed. */
  async load(dir) {
    const generation = this.generation;
    this.stale.delete(dir);
    try {
      const entries = await this.list_dir(dir);
      if (generation !== this.generation) return false;
      return this.model.setChildren(dir, entries);
    } catch {
      if (generation !== this.generation) return false;
      if (dir !== "" && dir === this.base) {
        // The terminal's folder is gone: show the project root.
        this.setBase("");
        this.model.remove(dir);
        return true;
      }
      if (dir === "" || !this.model.get(dir)) return false;
      // The folder is gone (deleted or renamed underneath us).
      this.model.remove(dir);
      return true;
    }
  }

  async ensureLoaded(dir) {
    if (this.model.isLoaded(dir) && !this.stale.has(dir)) return;
    if (this.model.isLoaded(dir)) {
      // Show the cached listing now; refresh it in the background.
      void this.load(dir).then((changed) => changed && this.requestRows());
      return;
    }
    await this.load(dir);
  }

  /**
   * Lists a closed folder the pointer is over, ahead of the click. A local
   * listing is kept: file events mark it stale like any other closed folder's.
   * Nothing watches a remote one, so it only helps a click while it is running.
   */
  listAhead(dir) {
    if (this.remote) void this.list_dir(dir).catch(() => {});
    else void this.load(dir).then(() => this.model.get(dir) || this.requestRows());
  }

  /** Lists every folder holding a changed file, for the changed-files view. */
  async loadChanged() {
    const dirs = new Set([""]);
    for (const path of this.git.changedFiles.keys()) for (const dir of ancestors_of(path)) dirs.add(dir);
    const results = await Promise.all([...dirs].map((dir) => (this.model.isLoaded(dir) ? false : this.load(dir))));
    if (results.some(Boolean)) this.requestRows();
  }

  // ---- Following the terminal ------------------------------------------------------

  async readFollowSetting(request = null) {
    try {
      this.follow = Boolean(await (request ?? muxy.settings?.get?.(FOLLOW_SETTING)));
    } catch {
      this.follow = false;
    }
  }

  setBase(base) {
    this.base = base;
    this.baseDepth = depth_of(base);
  }

  /** Coalesces the tab and pane events that arrive together into one check. */
  scheduleFollow() {
    // While loading, the terminal is only looked up once: check again after.
    this.followMissed = this.status !== "ready";
    if (!this.follow || this.followMissed) return;
    clearTimeout(this.followTimer);
    this.followTimer = setTimeout(() => void this.syncFollow(), FOLLOW_DELAY_MS);
  }

  /**
   * Starts the tree at the focused terminal's folder, or at the project root
   * when following is off, paused, or the terminal is outside the project.
   * With no terminal focused (an editor tab is active), the tree stays put.
   */
  async syncFollow({ render = true, panes: listed = null } = {}) {
    const token = ++this.followToken;
    const generation = this.generation;
    const stale = () => token !== this.followToken || generation !== this.generation;
    let target = { key: null, dir: "" };
    // Following the terminal works on local folders only; a remote tree shows its own folder.
    if (this.follow && this.root && !this.remote) {
      const panes = await (listed ?? list_panes());
      if (stale()) return;
      const found = terminal_dir(panes, this.root);
      if (!found) return;
      target = found;
    }
    if (target.key !== this.pausedKey) this.pausedKey = null;
    let base = target.dir === null || this.pausedKey ? "" : target.dir;
    if (base !== "") {
      await this.ensureLoaded(base);
      if (stale()) return;
      if (!this.model.isLoaded(base)) base = "";
    }
    this.followKey = target.key;
    this.outside = target.dir === null;
    const moved = base !== this.base;
    this.setBase(base);
    if (moved) {
      // Folders that changed while off screen were only marked stale.
      for (const dir of [...this.stale]) {
        if (this.isOnScreen(dir)) void this.load(dir).then((changed) => changed && this.requestRows());
      }
    }
    if (!render) return;
    if (moved) {
      this.scroller.scrollTop = 0;
      this.refreshRows();
    } else {
      this.renderBaseBar();
    }
  }

  /**
   * Reveals the focused terminal's folder in the tree: opens its parents,
   * selects it and scrolls to it. The folder the tree starts from stays as it
   * is, so this works with "Follow the terminal's folder" on or off.
   */
  async locate() {
    if (this.status !== "ready") return;
    if (this.remote) {
      toast("Locate isn’t available for a remote server.", "info", "Locate");
      return;
    }
    const found = terminal_dir(await list_panes(), this.root);
    if (!found) {
      toast("Focus a terminal to locate its folder.", "info", "Locate");
      return;
    }
    if (found.dir === null) {
      toast("The terminal is outside this project.", "info", "Locate");
      return;
    }
    if (this.filter) await this.toggleFilter();
    const dir = found.dir;
    if (dir === this.base || !is_within(dir, this.base)) {
      // The tree already starts at this folder, or at a deeper one: show the top.
      this.scroller.scrollTop = 0;
      this.list.render();
      return;
    }
    await this.reveal(dir);
  }

  /** Shows the project root until the terminal changes folder or another terminal is focused. */
  pauseFollow(paused) {
    this.pausedKey = paused ? this.followKey : null;
    void this.syncFollow();
  }

  renderBaseBar() {
    let content = null;
    if (!this.follow || this.status !== "ready") content = null;
    else if (this.base !== "") {
      const label = h("span", { class: "filter-label base-label", title: this.root ? `${this.root}/${strip_slash(this.base)}` : "" }, strip_slash(this.base));
      content = [label, h("button", { type: "button", class: "link-button", onClick: () => this.pauseFollow(true) }, "Project Root")];
    } else if (this.outside) {
      content = [h("span", { class: "filter-label" }, "Terminal is outside this project")];
    } else if (this.pausedKey && this.pausedKey === this.followKey) {
      content = [
        h("span", { class: "filter-label" }, "Project root"),
        h("button", { type: "button", class: "link-button", onClick: () => this.pauseFollow(false) }, "Terminal Folder"),
      ];
    }
    this.baseBar.hidden = content === null;
    if (content) this.baseBar.replaceChildren(...content);
  }

  /** A row's indent below the folder the tree starts from. */
  depth(entry) {
    return entry.depth - this.baseDepth;
  }

  // ---- File and git events -------------------------------------------------------

  onFileChanged(payload) {
    // Folders are being listed already: look at this again once they are in.
    if (this.status === "loading") this.missedChanges.push(payload);
    if (!this.root || this.status !== "ready" || this.remote) return;
    const rel = changed_rel(payload, this.root);
    if (rel === null) return;
    if (rel === "") {
      this.pendingAll = true;
      this.git.schedule();
    } else if (rel === ".git" || rel.startsWith(".git/")) {
      this.git.schedule();
      return;
    } else {
      // Re-list the nearest loaded folder when the change is inside it, or
      // creates a folder it doesn't know yet (FSEvents may only report the
      // deepest path of a new nested folder).
      const parent = parent_of(rel);
      let dir = parent;
      while (dir !== "" && !this.model.isLoaded(dir)) dir = parent_of(dir);
      if (dir === parent || !this.model.get(rel.slice(0, rel.indexOf("/", dir.length) + 1))) this.touch(dir);
      if (this.model.isLoaded(`${rel}/`)) this.touch(`${rel}/`);
      if (!this.model.isUnderIgnored(rel) && !this.model.get(rel)?.ignored) this.git.schedule();
    }
    if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flushChanges(), EVENT_FLUSH_MS);
  }

  /** Visible folders are re-listed now; collapsed ones refresh on next open. */
  touch(dir) {
    if (this.isOnScreen(dir)) this.pendingDirs.add(dir);
    else this.stale.add(dir);
  }

  isOnScreen(dir) {
    if (dir === this.base) return true;
    if (this.filter) return true;
    if (!is_within(dir, this.base)) return false;
    for (let d = dir; d !== this.base; d = parent_of(d)) if (!this.model.expanded.has(d)) return false;
    return true;
  }

  async flushChanges() {
    this.flushTimer = 0;
    let dirs;
    if (this.pendingAll) {
      dirs = this.model.loadedDirs().filter((dir) => {
        if (this.isOnScreen(dir)) return true;
        this.stale.add(dir);
        return false;
      });
    } else {
      dirs = [...this.pendingDirs];
    }
    this.pendingAll = false;
    this.pendingDirs.clear();
    const results = await Promise.all(dirs.map((dir) => this.load(dir)));
    if (!results.some(Boolean)) return;
    this.dropMissingSelection();
    this.requestRows();
  }

  onGitChange() {
    if (this.filter) {
      void this.loadChanged().then(() => this.requestRows());
      return;
    }
    this.list.render();
  }

  dropMissingSelection() {
    for (const path of this.selection) if (!this.model.get(path)) this.selection.delete(path);
    if (this.cursor && !this.model.get(this.cursor)) this.cursor = [...this.selection].at(-1) ?? null;
  }

  // ---- Rendering -----------------------------------------------------------------

  filterSpec() {
    if (!this.filter) return null;
    return {
      visible: (entry) => this.git.statusOf(entry) !== null,
      open: (entry) => !this.filterCollapsed.has(entry.path),
    };
  }

  isOpen(entry) {
    return this.filter ? !this.filterCollapsed.has(entry.path) : this.model.expanded.has(entry.path);
  }

  /** Coalesces structural refreshes from async work into one per frame. */
  requestRows() {
    if (this.rowsFrame) return;
    this.rowsFrame = requestAnimationFrame(() => {
      this.rowsFrame = 0;
      this.refreshRows();
    });
  }

  refreshRows() {
    if (this.rowsFrame) {
      cancelAnimationFrame(this.rowsFrame);
      this.rowsFrame = 0;
    }
    const rows = this.status === "ready" ? this.model.flatten(this.filterSpec(), this.base) : [];
    this.list.setItems(rows);
    // Open folders without a listing yet (restored, renamed, or opened while
    // their parent was collapsed) fill in as their listings arrive.
    for (const dir of this.model.missing) {
      if (!this.loads.has(dir)) void this.load(dir).then((changed) => changed && this.requestRows());
    }
    this.renderPlaceholder(rows.length);
    this.renderBaseBar();
    this.renderFilterBar();
    this.placeEditor();
    this.syncActiveDescendant();
  }

  renderPlaceholder(count) {
    let content = null;
    if (this.status === "loading") content = null;
    else if (this.status === "error") content = [h("div", { class: "placeholder-title" }, "Can’t show this folder"), h("div", {}, this.error)];
    else if (count === 0 && this.filter) {
      content = [
        h("div", { class: "placeholder-title" }, this.git.available ? "No changes" : "Not a git repository"),
        h("button", { type: "button", class: "link-button", onClick: () => void this.toggleFilter() }, "Show all files"),
      ];
    } else if (count === 0) content = [h("div", { class: "placeholder-title" }, "No files")];
    this.placeholder.hidden = content === null;
    if (content) this.placeholder.replaceChildren(...content);
  }

  renderFilterBar() {
    this.filterBar.hidden = !this.filter;
    if (!this.filter) return;
    const count = this.git.changedFiles.size;
    this.filterBar.replaceChildren(
      h("span", { class: "filter-label" }, count === 1 ? "1 changed file" : `${count} changed files`),
      h("button", { type: "button", class: "link-button", onClick: () => void this.toggleFilter() }, "Show All"),
    );
  }

  signature(entry) {
    const git = this.git.statusOf(entry) ?? "";
    return `${this.depth(entry)}${entry.dir ? (this.isOpen(entry) ? "o" : "c") : "f"}${this.selection.has(entry.path) ? "s" : ""}${
      this.cursor === entry.path ? "k" : ""
    }${this.drop === entry.path ? "d" : ""}${this.editing?.path === entry.path ? "e" : ""}${git}|${this.iconVersion}`;
  }

  createRow() {
    const twisty = h("span", { class: "row-twisty" }, icon_svg(CHEVRON, 12));
    const icon = h("span", { class: "row-icon" });
    const name = h("span", { class: "row-name" });
    const badge = h("span", { class: "row-badge" });
    const row = h("div", { class: "row", role: "treeitem", draggable: "true" }, twisty, icon, name, badge);
    row._icon = icon;
    row._name = name;
    row._badge = badge;
    row._iconKey = null;
    return row;
  }

  updateRow(row, entry) {
    const open = entry.dir && this.isOpen(entry);
    const selected = this.selection.has(entry.path);
    const git = this.git.statusOf(entry);
    row.dataset.path = entry.path;
    const depth = this.depth(entry);
    row.style.setProperty("--depth", String(depth));
    row.className = cls(
      "row",
      entry.dir && "row-dir",
      open && "row-open",
      selected && "row-selected",
      this.cursor === entry.path && "row-cursor",
      entry.ignored && "row-ignored",
      this.drop === entry.path && "row-drop",
      (this.editing?.path === entry.path || entry.draft) && "row-editing",
      git && GIT_CLASS[git],
    );
    row.setAttribute("aria-level", String(depth + 1));
    row.setAttribute("aria-selected", String(selected));
    if (entry.dir) row.setAttribute("aria-expanded", String(open));
    else row.removeAttribute("aria-expanded");
    row.draggable = !entry.draft;

    const iconKey = `${this.iconVersion}:${entry.dir ? (open ? "o" : "d") : "f"}:${entry.path}`;
    if (row._iconKey !== iconKey) {
      row._iconKey = iconKey;
      this.renderIcon(row._icon, entry, open);
    }
    if (row._name.textContent !== entry.name) row._name.textContent = entry.name;
    row.title = entry.draft ? "" : entry.path.replace(/\/$/, "");
    const badge = !entry.dir && git ? GIT_BADGE[git] : "";
    if (row._badge.textContent !== badge) row._badge.textContent = badge;
    row._badge.title = git ? GIT_LABEL[git] : "";
  }

  // ---- File icon themes ----------------------------------------------------------

  colorScheme() {
    return muxy.theme?.colorScheme === "light" ? "light" : "dark";
  }

  refreshIcons() {
    this.iconUris.clear();
    this.iconVersion += 1;
    this.list.invalidate();
    this.list.render();
  }

  /** Loads a theme and swaps every visible icon once it's ready (stroke icons meanwhile). */
  async applyIconTheme(id) {
    const token = ++this.iconToken;
    this.iconTheme = id;
    let theme = null;
    let failed = false;
    try {
      theme = await load_theme(id);
    } catch (err) {
      failed = true;
      toast(`Couldn’t load the icon theme: ${error_message(err)}`, "error");
    }
    if (token !== this.iconToken) return;
    if (!theme && !failed && id !== STROKE) {
      // Removed (e.g. deleted from another window): fall back.
      set_active_theme(STROKE);
      return;
    }
    // On a load error keep the stored choice and show minimal icons for now.
    this.iconResolver = theme ? new IconResolver(theme, this.colorScheme()) : null;
    this.scroller.classList.toggle("hide-twisties", Boolean(theme?.hidesExplorerArrows));
    this.refreshIcons();
  }

  renderIcon(host, entry, open) {
    const icon = this.iconResolver?.icon(entry.path, entry.dir, open);
    host.dataset.icon = icon?.id ?? "";
    if (icon && (icon.svg || icon.uri)) {
      let img = host.firstElementChild;
      if (!(img instanceof HTMLImageElement)) {
        img = h("img", { alt: "", width: "14", height: "14", draggable: "false" });
        host.replaceChildren(img);
      }
      let uri = this.iconUris.get(icon.id);
      if (uri === undefined) {
        uri = icon.uri ?? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(icon.svg)}`;
        this.iconUris.set(icon.id, uri);
      }
      if (img.getAttribute("src") !== uri) img.src = uri;
    } else if (icon?.font) {
      const font = this.iconResolver.theme.fonts[icon.font];
      const glyph = h("span", { class: "row-glyph" }, icon.char);
      glyph.style.fontFamily = `"${font.family}"`;
      if (icon.color) glyph.style.color = icon.color;
      const size = icon.size ?? font.size;
      if (size) glyph.style.fontSize = size;
      host.replaceChildren(glyph);
    } else {
      host.innerHTML = stroke_icon(entry.name, entry.dir ? (open ? "open" : "folder") : "file");
    }
  }

  async openThemeMenu() {
    const { builtin, imported, error } = await list_themes();
    const current = this.iconTheme;
    const title = (id, label) => (id === current ? `✓ ${label}` : label);
    const describe = (meta) =>
      `${meta.pack.displayName}${meta.pack.version ? ` ${meta.pack.version}` : ""} · ${meta.stats.icons} icons`;
    const items = [
      ...builtin.map((t) => ({ id: `theme:${t.id}`, title: title(t.id, t.label), subtitle: t.detail })),
      ...imported.map((m) => ({ id: `theme:${m.id}`, title: title(m.id, m.label), subtitle: describe(m) })),
      {
        id: "import",
        title: "Import VS Code Icon Theme (.vsix)…",
        subtitle: "Drop a .vsix file from Finder",
      },
    ];
    if (imported.length > 0) {
      items.push({ id: "remove", title: "Remove Imported Icon Themes…", subtitle: `${imported.length} imported` });
    }
    if (error) toast(`Imported icon themes are unavailable: ${error_message(error)}`, "error");

    let picked = null;
    try {
      picked = await muxy.modal.open({ placeholder: "Select file icon theme", items });
    } catch (err) {
      return alert_error("Can’t open the icon theme menu", err);
    }
    if (!picked) return;
    if (picked.id.startsWith("theme:")) set_active_theme(picked.id.slice(6));
    else if (picked.id === "import") await this.importIconTheme();
    else if (picked.id === "remove") await this.removeIconThemes(imported);
  }

  async importIconTheme() {
    let result = null;
    try {
      result = await muxy.modal.openWebview({
        entry: "panel/import.html",
        width: 560,
        height: 600,
        dismissOnOutsideClick: false,
      });
    } catch (err) {
      return alert_error("Can’t open the importer", err);
    }
    if (result && typeof result.select === "string") set_active_theme(result.select);
  }

  async removeIconThemes(imported) {
    const packs = new Map();
    for (const meta of imported) {
      if (!packs.has(meta.pack.id)) packs.set(meta.pack.id, { pack: meta.pack, themes: [] });
      packs.get(meta.pack.id).themes.push(meta);
    }
    const items = [];
    for (const { pack, themes } of packs.values()) {
      if (themes.length > 1) {
        items.push({
          id: `pack:${pack.id}`,
          title: `Remove ${pack.displayName} (all ${themes.length} themes)`,
          subtitle: themes.map((t) => t.label).join(", "),
        });
      }
      for (const t of themes) items.push({ id: `one:${t.id}`, title: `Remove ${t.label}`, subtitle: `${pack.displayName} ${pack.version}` });
    }
    const picked = await muxy.modal.open({ placeholder: "Remove an imported icon theme", items }).catch(() => null);
    if (!picked) return;
    const ids = picked.id.startsWith("pack:")
      ? packs.get(picked.id.slice(5)).themes.map((t) => t.id)
      : [picked.id.slice(4)];
    const names = imported.filter((m) => ids.includes(m.id)).map((m) => m.label);
    const ok = await confirm_action({
      title: ids.length > 1 ? `Remove ${ids.length} icon themes?` : `Remove “${names[0]}”?`,
      message: `${names.join(", ")} will be deleted from Files. You can import the .vsix again later.`,
      confirmLabel: "Remove",
      critical: true,
    });
    if (!ok) return;
    try {
      await remove_themes(ids);
      toast(ids.length > 1 ? `Removed ${ids.length} icon themes` : `Removed “${names[0]}”`);
    } catch (err) {
      await alert_error("Couldn’t remove the icon theme", err);
    }
  }

  syncActiveDescendant() {
    const index = this.cursor ? this.model.indexOf(this.cursor) : -1;
    if (index === -1) this.scroller.removeAttribute("aria-activedescendant");
    else this.scroller.setAttribute("aria-activedescendant", `row-${index}`);
  }

  /** Re-renders rows whose state changed (selection, git, drop target). */
  paint() {
    this.list.render();
    this.syncActiveDescendant();
  }

  // ---- Selection -----------------------------------------------------------------

  rows() {
    return this.model.rows;
  }

  select(path, { extend = false, toggle = false, reveal = true } = {}) {
    if (!path) return;
    if (toggle) {
      const next = new Set(this.selection);
      if (next.has(path) && next.size > 1) next.delete(path);
      else next.add(path);
      this.selection = next;
      this.anchor = path;
    } else if (extend && this.anchor && this.model.indexOf(this.anchor) !== -1) {
      const a = this.model.indexOf(this.anchor);
      const b = this.model.indexOf(path);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      this.selection = new Set(this.rows().slice(lo, hi + 1).filter((entry) => !entry.draft).map((entry) => entry.path));
    } else {
      this.selection = new Set([path]);
      this.anchor = path;
    }
    this.cursor = path;
    this.paint();
    if (reveal) this.list.scrollToIndex(this.model.indexOf(path));
    this.saveMemory();
  }

  selectedPaths() {
    return this.rows().filter((entry) => this.selection.has(entry.path) && !entry.draft).map((entry) => entry.path);
  }

  // ---- Pointer ----------------------------------------------------------------------

  rowFromEvent(event) {
    const row = event.target.closest?.(".row");
    return row && row._item && !row.hidden ? row._item : null;
  }

  bindPointer() {
    this.scroller.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const entry = this.rowFromEvent(event);
      if (!entry || entry.draft) return;
      this.pointerDown = { path: entry.path, deferred: false };
      if (event.metaKey || event.ctrlKey) this.select(entry.path, { toggle: true, reveal: false });
      else if (event.shiftKey) this.select(entry.path, { extend: true, reveal: false });
      // Pressing an already-selected row keeps a multi-selection intact until
      // release, so it can be dragged; a plain click then narrows it.
      else if (this.selection.has(entry.path) && this.selection.size > 1) this.pointerDown.deferred = true;
      else this.select(entry.path, { reveal: false });
    });

    // Every click acts, including the 2nd, 3rd, … of a rapid series: clicking
    // a folder repeatedly keeps toggling it. Re-opening a file is harmless —
    // `open_file` focuses the tab it just opened instead of adding another.
    this.scroller.addEventListener("click", (event) => {
      const entry = this.rowFromEvent(event);
      if (!entry) {
        if (event.target === this.scroller || event.target === this.canvas) this.clearSelection();
        this.focusTree();
        return;
      }
      if (entry.draft || event.metaKey || event.ctrlKey || event.shiftKey) return this.focusTree();
      const pressed = this.pointerDown?.path === entry.path ? this.pointerDown : null;
      // Narrow a deferred multi-selection; also covers clicks with no
      // preceding pointerdown (assistive tech, synthetic events).
      if (!pressed || pressed.deferred) this.select(entry.path, { reveal: false });
      this.pointerDown = null;
      this.focusTree();
      this.activate(entry);
    });

    // Double-clicking a file keeps its tab, as in an IDE: the next file you
    // open goes to a new tab instead of replacing this one.
    this.scroller.addEventListener("dblclick", (event) => {
      const entry = this.rowFromEvent(event);
      if (entry && !entry.dir && !entry.draft) keep_editor(this.root, entry.path);
    });

    this.scroller.addEventListener("pointerover", (event) => {
      const entry = this.rowFromEvent(event);
      if (entry?.dir && !entry.draft && !this.model.isLoaded(entry.path)) this.listAhead(entry.path);
    });

    this.scroller.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      const entry = this.rowFromEvent(event);
      if (entry?.draft) return;
      if (entry && !this.selection.has(entry.path)) this.select(entry.path, { reveal: false });
      this.showMenu(entry, event.clientX, event.clientY);
    });
  }

  clearSelection() {
    if (this.selection.size === 0) return;
    this.selection = new Set();
    this.anchor = null;
    this.paint();
    this.saveMemory();
  }

  focusTree({ initial = false } = {}) {
    if (this.editing || menu_open()) return;
    const active = document.activeElement;
    if (active && active !== this.scroller && active !== document.body && /^(INPUT|TEXTAREA|BUTTON)$/.test(active.tagName)) return;
    if (initial && this.didInitialFocus) return;
    this.didInitialFocus = true;
    this.scroller.focus({ preventScroll: true });
  }

  setPointerOver(over) {
    if (this.pointerOver === over) return;
    this.pointerOver = over;
    if (over) write_string(POINTER_KEY, "1");
    else remove_key(POINTER_KEY);
  }

  // ---- Activation ----------------------------------------------------------------------

  activate(entry) {
    if (entry.dir) void this.toggle(entry.path);
    else void this.openFile(entry.path);
  }

  /**
   * The edge files open at in a split pane, or null to open them in a tab.
   * Kept until a setting changes, so opening a file doesn't wait for it.
   */
  readSplitEdge() {
    const get = async (key) => {
      try {
        return Boolean(await muxy.settings?.get?.(key));
      } catch {
        return false;
      }
    };
    this.splitEdge ??= Promise.all(SPLIT_SETTINGS.map(get)).then(([split, below]) => (split ? (below ? "down" : "right") : null));
    return this.splitEdge;
  }

  async openFile(path) {
    try {
      const edge = await this.readSplitEdge();
      if (edge) await open_file_beside(path, edge);
      else await open_file(path);
    } catch (err) {
      toast(error_message(err), "error", "Open file");
    }
  }

  async openFileBeside(path, edge) {
    try {
      await open_file_beside(path, edge);
    } catch (err) {
      toast(error_message(err), "error", "Open in split pane");
    }
  }

  async toggle(dir, open = !this.isOpen(this.model.get(dir) ?? { path: dir, dir: true })) {
    if (this.filter) {
      if (open) this.filterCollapsed.delete(dir);
      else this.filterCollapsed.add(dir);
      this.refreshRows();
      return;
    }
    if (!open) {
      this.model.expanded.delete(dir);
      if (this.cursor && is_within(this.cursor, dir)) this.select(dir);
      this.refreshRows();
      this.saveMemory();
      return;
    }
    this.model.expanded.add(dir);
    this.saveMemory();
    if (this.model.isLoaded(dir)) {
      this.refreshRows();
      void this.ensureLoaded(dir);
      return;
    }
    // Turn the chevron now; the children follow the listing.
    this.list.render();
    await this.load(dir);
    if (this.model.expanded.has(dir)) this.refreshRows();
  }

  collapseAll() {
    if (this.filter) {
      for (const entry of this.rows()) if (entry.dir) this.filterCollapsed.add(entry.path);
    } else {
      this.model.expanded.clear();
    }
    const top = this.cursor && is_within(this.cursor, this.base) ? this.base + this.cursor.slice(this.base.length).split("/")[0] : null;
    this.refreshRows();
    if (top) {
      const path = this.model.get(`${top}/`) ? `${top}/` : top;
      if (this.model.indexOf(path) !== -1) this.select(path);
    }
    this.scroller.scrollTop = 0;
    this.list.render();
    this.saveMemory();
  }

  async toggleFilter() {
    this.filter = !this.filter;
    this.filterCollapsed.clear();
    if (this.filter) {
      await this.git.refresh();
      await this.loadChanged();
    }
    this.refreshRows();
    if (this.cursor) this.list.scrollToIndex(this.model.indexOf(this.cursor), { center: true });
  }

  // ---- Reveal ------------------------------------------------------------------------

  onActiveEditor({ center = false } = {}) {
    const active = read_json(ACTIVE_KEY);
    if (!active || !this.root || active.root !== this.root || typeof active.path !== "string") return;
    if (this.lastRevealed === `${active.pane}:${active.path}:${active.at}`) return;
    this.lastRevealed = `${active.pane}:${active.path}:${active.at}`;
    this.revealedActive = true;
    void this.reveal(active.path, { center });
  }

  async reveal(path, { center = true } = {}) {
    if (this.filter || this.status !== "ready" || !is_within(path, this.base)) return;
    const generation = this.generation;
    const dirs = ancestors_of(path).filter((dir) => is_within(dir, this.base));
    // All ancestors are listed in parallel rather than one level at a time.
    await Promise.all([this.base, ...dirs].map((dir) => this.ensureLoaded(dir)));
    if (generation !== this.generation || !this.model.get(path)) return;
    let opened = false;
    for (const dir of dirs) {
      if (!this.model.expanded.has(dir)) {
        this.model.expanded.add(dir);
        opened = true;
      }
    }
    if (opened) {
      this.refreshRows();
      this.saveMemory();
    }
    if (this.editing) return;
    this.selection = new Set([path]);
    this.cursor = this.anchor = path;
    this.paint();
    this.list.scrollToIndex(this.model.indexOf(path), { center });
    this.saveMemory();
  }

  // ---- Keyboard --------------------------------------------------------------------

  bindKeyboard() {
    this.scroller.addEventListener("keydown", (event) => {
      if (this.editing || menu_open() || event.target !== this.scroller) return;
      const rows = this.rows();
      const index = this.cursor ? this.model.indexOf(this.cursor) : -1;
      const entry = index === -1 ? null : rows[index];
      const extend = event.shiftKey;
      const page = Math.max(1, Math.floor(this.scroller.clientHeight / ROW_HEIGHT) - 1);
      const moveTo = (i) => {
        if (rows.length === 0) return;
        const target = rows[Math.max(0, Math.min(rows.length - 1, i))];
        this.select(target.path, { extend });
      };

      if ((event.metaKey && event.key === "Backspace") || (!event.metaKey && !event.ctrlKey && !event.altKey && (event.key === "Delete" || event.key === "Backspace"))) {
        const paths = this.selectedPaths();
        if (paths.length === 0) return;
        event.preventDefault();
        void this.deletePaths(paths);
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      switch (event.key) {
        case "ArrowDown":
          event.preventDefault();
          moveTo(index === -1 ? 0 : index + 1);
          return;
        case "ArrowUp":
          event.preventDefault();
          moveTo(index === -1 ? rows.length - 1 : index - 1);
          return;
        case "PageDown":
          event.preventDefault();
          moveTo(index + page);
          return;
        case "PageUp":
          event.preventDefault();
          moveTo(index - page);
          return;
        case "Home":
          event.preventDefault();
          moveTo(0);
          return;
        case "End":
          event.preventDefault();
          moveTo(rows.length - 1);
          return;
        case "ArrowRight":
          event.preventDefault();
          if (!entry) return moveTo(0);
          if (!entry.dir) return;
          if (!this.isOpen(entry)) void this.toggle(entry.path, true);
          else if (rows[index + 1]?.depth > entry.depth) this.select(rows[index + 1].path);
          return;
        case "ArrowLeft": {
          event.preventDefault();
          if (!entry) return moveTo(0);
          if (entry.dir && this.isOpen(entry)) return void this.toggle(entry.path, false);
          const parent = parent_of(entry.path);
          if (parent && this.model.indexOf(parent) !== -1) this.select(parent);
          return;
        }
        case "Enter":
        case " ":
          if (!entry) return;
          event.preventDefault();
          this.activate(entry);
          return;
        case "F2":
          if (!entry) return;
          event.preventDefault();
          this.startRename(entry.path);
          return;
        case "Escape":
          if (this.selection.size > 1 && this.cursor) {
            event.preventDefault();
            this.select(this.cursor);
          }
          return;
        default:
          this.typeAhead(event);
      }
    });
  }

  typeAhead(event) {
    if (event.key.length !== 1 || !/\S/.test(event.key)) return;
    event.preventDefault();
    clearTimeout(this.typeahead.timer);
    this.typeahead.text += event.key.toLowerCase();
    this.typeahead.timer = setTimeout(() => (this.typeahead.text = ""), TYPEAHEAD_RESET_MS);
    const rows = this.rows();
    const text = this.typeahead.text;
    const start = this.cursor ? this.model.indexOf(this.cursor) : -1;
    // A repeated single letter cycles; a longer prefix refines in place.
    const offset = text.length > 1 ? 0 : 1;
    for (let i = 0; i < rows.length; i += 1) {
      const entry = rows[(start + offset + i + rows.length) % rows.length];
      if (!entry.draft && entry.name.toLowerCase().startsWith(text)) {
        this.select(entry.path);
        return;
      }
    }
  }

  // ---- Context menu ----------------------------------------------------------------

  showMenu(entry, x, y) {
    const paths = entry ? this.selectedPaths() : [];
    const multi = paths.length > 1;
    const restore = () => this.focusTree();
    if (multi) {
      open_menu(
        [
          { label: "Reveal in Finder", run: () => reveal_in_finder(paths) },
          { label: "Copy Paths", run: () => this.copyPaths(paths, true) },
          { label: "Copy Relative Paths", run: () => this.copyPaths(paths, false) },
          "-",
          { label: `Delete ${paths.length} Items`, danger: true, hint: "⌘⌫", run: () => void this.deletePaths(paths) },
        ],
        x,
        y,
        restore,
      );
      return;
    }
    if (!entry) {
      open_menu(
        [
          { label: "New File…", run: () => void this.startCreate(this.base, "file") },
          { label: "New Folder…", run: () => void this.startCreate(this.base, "folder") },
          "-",
          { label: "Reveal in Finder", run: () => reveal_in_finder(this.base) },
          { label: "Open in Terminal", run: () => this.openTerminal(this.base) },
          "-",
          { label: "Collapse All", run: () => this.collapseAll() },
          { label: "Refresh", run: () => void this.reload() },
        ],
        x,
        y,
        restore,
      );
      return;
    }
    const dir = entry.dir ? entry.path : parent_of(entry.path);
    open_menu(
      [
        ...(entry.dir ? [] : [{ label: "Open", run: () => void this.openFile(entry.path) }, { label: "Open in Vertical Split (Right)", run: () => void this.openFileBeside(entry.path, "right") }, { label: "Open in Horizontal Split (Below)", run: () => void this.openFileBeside(entry.path, "down") }, { label: "Open with Default App", run: () => open_externally(entry.path) }, "-"]),
        { label: "New File…", run: () => void this.startCreate(dir, "file") },
        { label: "New Folder…", run: () => void this.startCreate(dir, "folder") },
        "-",
        ...(this.remote && !entry.dir ? [{ label: "Download…", run: () => void this.downloadFile(entry) }, "-"] : []),
        { label: "Reveal in Finder", run: () => reveal_in_finder(entry.path) },
        { label: "Open in Terminal", run: () => this.openTerminal(dir) },
        "-",
        { label: "Copy Path", run: () => this.copyPaths([entry.path], true) },
        { label: "Copy Relative Path", run: () => this.copyPaths([entry.path], false) },
        "-",
        { label: "Rename…", hint: "F2", run: () => this.startRename(entry.path) },
        { label: "Duplicate", run: () => void this.duplicate(entry.path) },
        "-",
        { label: "Delete", danger: true, hint: "⌘⌫", run: () => void this.deletePaths([entry.path]) },
      ],
      x,
      y,
      restore,
    );
  }

  /** Downloads a file from the SSH host into a folder the user picks. */
  async downloadFile(entry) {
    const remote = this.remote;
    if (!remote) return;
    const name = entry.name;
    try {
      const folder = await muxy.dialog.pickFolder({
        title: `Download “${name}”`,
        message: `Choose where to save “${name}” on this computer`,
      });
      if (!folder) return;
      const target = `${folder.replace(/\/+$/, "")}/${name}`;
      const exists = await muxy.exec(["test", "-e", target]);
      if (exists.exitCode === 0) {
        const choice = await muxy.dialog.confirm({
          title: `“${name}” already exists`,
          message: `Replace the file in ${folder}?`,
          buttons: ["Replace", "Cancel"],
          default: "Cancel",
          cancel: "Cancel",
        });
        if (choice !== "Replace") return;
      }
      toast(`Downloading ${name}…`, "info", "Download");
      await fs.download(entry.path, target, remote);
      toast(`Saved to ${target}`, "info", "Download");
    } catch (err) {
      toast(error_message(err), "error", "Download");
    }
  }

  copyPaths(paths, absolute) {
    const text = paths
      .map((path) => {
        const rel = strip_slash(path);
        const base = this.remote?.root ?? this.root;
        return absolute && base ? (rel ? `${base}/${rel}` : base) : rel || ".";
      })
      .join("\n");
    void copy_text(text, paths.length === 1 ? "Path copied" : `${paths.length} paths copied`);
  }

  openTerminal(dir) {
    const directory = strip_slash(dir);
    if (this.remote) {
      const target = directory ? `${this.remote.root}/${directory}` : this.remote.root;
      const command = ["ssh", ...(this.remote.opts ?? []).map(shq), "-t", shq(this.remote.dest), shq(`cd ${shq(target)} && exec "\$SHELL" -l`)].join(" ");
      void muxy.tabs.open({ kind: "terminal", command }).catch((err) => toast(error_message(err), "error", "Open in Terminal"));
      return;
    }
    void muxy.tabs
      .open(directory ? { kind: "terminal", directory } : { kind: "terminal" })
      .catch((err) => toast(error_message(err), "error", "Open in Terminal"));
  }

  // ---- Inline editing (rename, new file / folder) ----------------------------------

  placeEditor() {
    if (!this.editing) return;
    const index = this.model.indexOf(this.editing.path);
    if (index === -1) {
      this.cancelEdit();
      return;
    }
    const entry = this.rows()[index];
    this.editing.input.place(index, this.depth(entry), ROW_HEIGHT);
  }

  beginEdit(path, value, selectEnd, commit) {
    this.cancelEdit();
    const index = this.model.indexOf(path);
    if (index === -1) return;
    const input = new InlineInput(this.canvas, {
      commit,
      cancel: () => this.cancelEdit(true),
    });
    this.editing = { path, input };
    this.list.scrollToIndex(index);
    this.paint();
    input.show(index, this.depth(this.rows()[index]), ROW_HEIGHT, value, selectEnd);
  }

  cancelEdit(refocus = false) {
    const editing = this.editing;
    if (!editing) return;
    this.editing = null;
    editing.input.remove();
    if (this.model.draft) {
      this.model.setDraft(null);
      this.refreshRows();
    } else {
      this.paint();
    }
    if (refocus) this.focusTree();
  }

  nameTaken(parent, name, except = null) {
    const lower = name.toLowerCase();
    return (this.model.children.get(parent) ?? []).some((entry) => entry.path !== except && entry.name.toLowerCase() === lower);
  }

  startRename(path) {
    const entry = this.model.get(path);
    if (!entry || entry.draft) return;
    const { stem } = split_name(entry.name, entry.dir);
    this.beginEdit(path, entry.name, stem.length, async (value) => {
      if (!value || value === entry.name) {
        this.cancelEdit(true);
        return null;
      }
      const invalid = validate_name(value);
      if (invalid) return invalid;
      const parent = parent_of(path);
      if (this.nameTaken(parent, value, path)) return `“${value}” already exists here.`;
      try {
        await fs.rename(strip_slash(path), value);
      } catch (err) {
        return error_message(err);
      }
      const to = entry.dir ? `${parent}${value}/` : `${parent}${value}`;
      const wasSelected = this.cursor === path;
      this.model.moveExpanded(path, to);
      this.model.remove(path);
      this.model.insert({ ...entry, path: to, name: value });
      this.announceMove(path, to);
      this.editing?.input.remove();
      this.editing = null;
      this.refreshRows();
      if (wasSelected || this.selection.has(path)) this.select(to);
      this.focusTree();
      void this.load(parent).then((changed) => changed && this.requestRows());
      return null;
    });
  }

  async startCreate(parent, kind) {
    if (this.filter) await this.toggleFilter();
    await this.ensureLoaded(parent);
    if (parent !== this.base && !this.model.expanded.has(parent)) {
      this.model.expanded.add(parent);
      this.saveMemory();
    }
    this.cancelEdit();
    this.model.setDraft(parent, kind);
    this.refreshRows();
    const draftPath = this.model.draft.path;
    this.beginEdit(draftPath, "", 0, async (value) => {
      if (!value) {
        this.cancelEdit(true);
        return null;
      }
      const invalid = validate_name(value);
      if (invalid) return invalid;
      if (this.nameTaken(parent, value)) return `“${value}” already exists here.`;
      const rel = `${parent}${value}`;
      try {
        // Double-check on disk: never overwrite a file the listing hasn't shown yet.
        const exists = await fs.stat(rel).then(() => true, () => false);
        if (exists) return `“${value}” already exists here.`;
        if (kind === "folder") await fs.mkdir(rel);
        else await fs.write(rel, "");
      } catch (err) {
        return error_message(err);
      }
      const path = kind === "folder" ? `${rel}/` : rel;
      this.model.setDraft(null);
      this.model.insert({ path, name: value, dir: kind === "folder", ignored: false, depth: depth_of(path) - 1 });
      this.editing?.input.remove();
      this.editing = null;
      this.refreshRows();
      this.select(path);
      this.focusTree();
      if (kind === "file") void this.openFile(path);
      void this.load(parent).then((changed) => changed && this.requestRows());
      return null;
    });
  }

  /** Lets editor tabs follow a rename or move of the file they show. */
  announceMove(from, to) {
    announce_move(this.root, from, to);
  }

  // ---- File operations ------------------------------------------------------------

  async duplicate(path) {
    const entry = this.model.get(path);
    if (!entry) return;
    const parent = parent_of(path);
    const { stem, ext } = split_name(entry.name, entry.dir);
    let name = `${stem} copy${ext}`;
    for (let n = 2; this.nameTaken(parent, name); n += 1) name = `${stem} copy ${n}${ext}`;
    const dest = `${parent}${name}`;
    try {
      const res = await fs.run(["cp", "-R", strip_slash(path), dest]);
      if (res.exitCode !== 0) throw new Error(res.stderr.trim() || `cp exited with ${res.exitCode}`);
    } catch (err) {
      return alert_error("Duplicate", err);
    }
    const copy = entry.dir ? dir_path(dest) : dest;
    this.model.insert({ ...entry, path: copy, name });
    this.refreshRows();
    this.select(copy);
    void this.load(parent).then((changed) => changed && this.requestRows());
  }

  async deletePaths(paths) {
    // Deleting a folder already covers anything selected inside it.
    const targets = paths.filter((path) => !paths.some((other) => other !== path && other.endsWith("/") && is_within(path, other)));
    if (targets.length === 0) return;
    const label = targets.length === 1 ? `“${basename(targets[0])}”` : `${targets.length} items`;
    const remote = current_remote();
    const ok = await confirm_action(
      remote
        ? {
            title: `Permanently delete ${label} on ${remote.dest}?`,
            message: "Remote files are deleted right away, not moved to a Trash. This can’t be undone.",
            confirmLabel: "Delete",
            critical: true,
          }
        : {
            title: `Move ${label} to the Trash?`,
            message: "You can restore items from the Trash.",
            confirmLabel: "Move to Trash",
            critical: true,
          },
    );
    if (!ok) return this.focusTree();
    try {
      await fs.delete(targets.map(strip_slash));
    } catch (err) {
      await alert_error("Delete", err);
      return this.focusTree();
    }
    // Land the cursor on the row after the deleted block (or before it).
    const rows = this.rows();
    const indices = targets.map((path) => this.model.indexOf(path)).filter((i) => i !== -1);
    const first = indices.length ? Math.min(...indices) : 0;
    const last = indices.length ? Math.max(...indices) : -1;
    let next = null;
    for (let i = last + 1; i < rows.length; i += 1) {
      if (!targets.some((path) => rows[i].path === path || is_within(rows[i].path, path))) {
        next = rows[i].path;
        break;
      }
    }
    for (const path of targets) this.model.remove(path);
    this.selection = new Set();
    this.refreshRows();
    const landing = next ?? this.rows()[first - 1]?.path ?? null;
    if (landing && this.model.indexOf(landing) !== -1) this.select(landing);
    this.focusTree();
  }

  async move(paths, target) {
    const sources = paths.filter((path) => parent_of(path) !== target && !(path.endsWith("/") && (path === target || is_within(target, path))));
    if (sources.length === 0) return;
    for (const path of sources) {
      if (this.nameTaken(target, basename(path))) {
        return alert_error("Move", new Error(`An item named “${basename(path)}” already exists in ${strip_slash(target) || "the project root"}.`));
      }
    }
    try {
      await fs.move(sources.map(strip_slash), strip_slash(target));
    } catch (err) {
      return alert_error("Move", err);
    }
    const moved = [];
    for (const path of sources) {
      const to = `${target}${basename(path)}${path.endsWith("/") ? "/" : ""}`;
      const entry = this.model.get(path);
      this.model.moveExpanded(path, to);
      this.model.remove(path);
      if (entry && this.model.isLoaded(target)) this.model.insert({ ...entry, path: to, depth: depth_of(to) - 1 });
      this.announceMove(path, to);
      moved.push(to);
    }
    if (target !== this.base) this.model.expanded.add(target);
    await this.ensureLoaded(target);
    this.refreshRows();
    this.selection = new Set(moved.filter((path) => this.model.indexOf(path) !== -1));
    this.cursor = this.anchor = [...this.selection].at(-1) ?? null;
    this.paint();
    if (this.cursor) this.list.scrollToIndex(this.model.indexOf(this.cursor));
    this.saveMemory();
    this.focusTree();
  }

  // ---- Drag and drop -----------------------------------------------------------------

  bindDrag() {
    const DRAG_TYPE = "application/x-muxy-path";

    this.scroller.addEventListener("dragstart", (event) => {
      const entry = this.rowFromEvent(event);
      if (!entry || entry.draft || this.editing) return event.preventDefault();
      const paths = this.selection.has(entry.path) ? this.selectedPaths() : [entry.path];
      if (!this.selection.has(entry.path)) this.select(entry.path, { reveal: false });
      this.drag = { paths };
      const dt = event.dataTransfer;
      dt.effectAllowed = "copyMove";
      dt.setData(DRAG_TYPE, paths.join("\n"));
      if (this.root && !this.remote) {
        const abs = paths.map((path) => `${this.root}/${strip_slash(path)}`);
        dt.setData("text/uri-list", abs.map((p) => `file://${p.split("/").map(encodeURIComponent).join("/")}`).join("\r\n"));
        dt.setData("text/plain", abs.join("\n"));
      } else {
        dt.setData("text/plain", paths.map(strip_slash).join("\n"));
      }
    });

    this.scroller.addEventListener("dragover", (event) => {
      if (!this.drag || !event.dataTransfer?.types.includes(DRAG_TYPE)) return;
      const index = this.list.indexAtClientY(event.clientY);
      const entry = index === -1 ? null : this.rows()[index];
      const target = !entry ? this.base : entry.dir ? entry.path : parent_of(entry.path);
      const allowed = this.drag.paths.some((path) => parent_of(path) !== target && !(path.endsWith("/") && (path === target || is_within(target, path))));
      event.preventDefault();
      event.dataTransfer.dropEffect = allowed ? "move" : "none";
      this.setDrop(allowed ? target : null, entry);
      this.autoScroll(event.clientY);
    });

    this.scroller.addEventListener("dragleave", (event) => {
      if (!this.scroller.contains(event.relatedTarget)) this.setDrop(null);
    });

    this.scroller.addEventListener("drop", (event) => {
      if (!this.drag) return;
      event.preventDefault();
      const target = this.drop;
      const paths = this.drag.paths;
      this.endDrag();
      if (target !== null) void this.move(paths, target);
    });

    this.scroller.addEventListener("dragend", () => this.endDrag());
  }

  setDrop(target, hovered = null) {
    if (target !== this.drop) {
      this.drop = target;
      this.scroller.classList.toggle("tree-drop-root", target === this.base);
      clearTimeout(this.springTimer);
      // Hovering a closed folder while dragging springs it open.
      if (target && hovered?.dir && hovered.path === target && !this.isOpen(hovered)) {
        this.springTimer = setTimeout(() => this.drop === target && void this.toggle(target, true), SPRING_LOAD_MS);
      }
      this.paint();
    }
  }

  autoScroll(clientY) {
    const rect = this.scroller.getBoundingClientRect();
    const edge = ROW_HEIGHT * 1.5;
    if (clientY < rect.top + edge) this.scroller.scrollTop -= ROW_HEIGHT / 2;
    else if (clientY > rect.bottom - edge) this.scroller.scrollTop += ROW_HEIGHT / 2;
  }

  endDrag() {
    this.drag = null;
    clearTimeout(this.springTimer);
    this.setDrop(null);
  }
}
