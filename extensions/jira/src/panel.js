import { DEFAULT_FILTERS, DEFAULT_JQL, buildJql, client, issueKeyFromBranch, normalizeSite, quoteJql } from "./jira.js";

const app = document.getElementById("app");
const state = { api: null, config: null, mode: "filters", filters: { ...DEFAULT_FILTERS }, jql: DEFAULT_JQL, options: null, issues: [], next: null, branchKey: null, error: "", loading: false };
const ASSIGNEES = [["me", "Assigned to me"], ["unassigned", "Unassigned"], ["any", "Anyone"]];
const STATUSES = [["open", "Open"], ["todo", "To Do"], ["progress", "In Progress"], ["done", "Done"], ["any", "Any status"]];
const SORTS = [["updated", "Recently updated"], ["created", "Newest"], ["priority", "Priority"]];
const query = () => (state.mode === "jql" ? state.jql : buildJql(state.filters));
const saveView = () => muxy.storage.set("view", { mode: state.mode, filters: state.filters, jql: state.jql });

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key === "class") el.className = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat(Infinity)) if (child != null && child !== false) el.append(child instanceof Node ? child : String(child));
  return el;
}

const fill = (el, ...nodes) => el.replaceChildren(...nodes.flat(Infinity).filter((node) => node != null && node !== false));
const show = (...nodes) => fill(app, ...nodes);
const message = (err) => String(err?.message ?? err ?? "Something went wrong.");
const when = (iso) => (iso ? new Date(iso).toLocaleString() : "");
const fetcher = (url, opts) => muxy.http.fetch(url, opts);

function statusChip(issue) {
  return h("span", { class: `chip chip-${issue.statusCategory || "none"}` }, issue.status || "—");
}

async function openInBrowser(key) {
  try {
    await muxy.tabs.open({ kind: "browser", url: state.api.browseUrl(key) });
  } catch (err) {
    muxy.toast?.({ title: "Couldn't open Jira", body: message(err) });
  }
}

function setupView(error = "") {
  const site = h("input", { type: "text", placeholder: "your-team.atlassian.net", value: state.config?.site ?? "", autocomplete: "off" });
  const email = h("input", { type: "email", placeholder: "you@example.com", value: state.config?.email ?? "", autocomplete: "off" });
  const token = h("input", { type: "password", placeholder: state.config?.token ? "Saved — leave blank to keep" : "API token", autocomplete: "off" });
  const status = h("p", { class: "error", role: "alert" }, error);
  const save = h("button", { type: "submit", class: "primary" }, "Connect");
  const form = h(
    "form",
    {
      class: "setup",
      onsubmit: async (event) => {
        event.preventDefault();
        save.disabled = true;
        status.textContent = "";
        try {
          const config = { site: normalizeSite(site.value), email: email.value.trim(), token: token.value.trim() || state.config?.token || "" };
          if (!config.email || !config.token) throw new Error("Enter your Atlassian email and an API token.");
          const api = client(config, fetcher);
          await api.myself();
          await muxy.storage.set("config", config);
          state.config = config;
          state.api = api;
          void listView(true);
        } catch (err) {
          status.textContent = message(err);
          save.disabled = false;
        }
      },
    },
    h("h1", {}, "Connect to Jira"),
    h("p", { class: "muted" }, "Jira Cloud only. Create an API token at id.atlassian.com → Security → API tokens."),
    h("label", {}, "Site", site),
    h("label", {}, "Email", email),
    h("label", {}, "API token", token),
    status,
    h("div", { class: "row" }, save, state.api ? h("button", { type: "button", onclick: () => void listView() }, "Cancel") : null),
  );
  show(form);
  (state.config?.site ? token : site).focus();
}

function issueRow(issue, pinned = false) {
  return h(
    "button",
    { type: "button", class: `issue${pinned ? " pinned" : ""}`, title: issue.summary, onclick: () => void detailView(issue.key) },
    h("div", { class: "issue-top" }, h("span", { class: "key" }, issue.key), h("span", { class: "muted small" }, issue.type), statusChip(issue)),
    h("div", { class: "summary" }, issue.summary),
  );
}

async function currentBranchKey() {
  try {
    return issueKeyFromBranch((await muxy.git.repoInfo())?.currentBranch);
  } catch {
    return null;
  }
}

async function load(more = false) {
  state.loading = true;
  state.error = "";
  render();
  try {
    const [page, branchKey] = await Promise.all([state.api.search(query(), more ? state.next : null), more ? state.branchKey : currentBranchKey()]);
    state.issues = more ? [...state.issues, ...page.issues] : page.issues;
    state.next = page.nextPageToken;
    state.branchKey = branchKey;
    if (!more) state.branchIssue = branchKey ? state.issues.find((i) => i.key === branchKey) ?? (await state.api.search(`key = ${quoteJql(branchKey)}`).catch(() => null))?.issues[0] ?? null : null;
  } catch (err) {
    state.error = message(err);
  }
  state.loading = false;
  render();
}

let render = () => {};

function select(label, value, choices, onchange) {
  return h("select", { "aria-label": label, title: label, onchange: (event) => onchange(event.target.value) }, choices.map(([v, text]) => h("option", { value: v, selected: v === value }, text)));
}

function withCurrent(choices, value) {
  return value && !choices.some(([v]) => v === value) ? [...choices, [value, value]] : choices;
}

async function loadOptions(redraw) {
  if (state.options) return;
  state.options = { projects: [], types: [] };
  const [projects, types] = await Promise.all([state.api.projects().catch(() => []), state.api.issueTypes().catch(() => [])]);
  state.options = { projects, types };
  redraw();
}

function listView(refresh = false) {
  const filtering = state.mode === "filters";
  const input = h("input", {
    type: "text",
    class: filtering ? "search" : "jql",
    value: filtering ? state.filters.text : state.jql,
    placeholder: filtering ? "Search text or an issue key" : DEFAULT_JQL,
    spellcheck: "false",
    "aria-label": filtering ? "Search" : "JQL",
    onkeydown: (event) => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      head.requestSubmit();
    },
  });
  const apply = async () => {
    await saveView();
    void load();
  };
  const setFilter = (key) => (value) => {
    state.filters = { ...state.filters, text: input.value.trim(), [key]: value };
    void apply();
  };
  const filterRow = h("div", { class: "filters" });
  const drawFilters = () => {
    const projects = (state.options?.projects ?? []).map((p) => [p.key, `${p.name} (${p.key})`]);
    const types = (state.options?.types ?? []).map((t) => [t, t]);
    fill(
      filterRow,
      select("Assignee", state.filters.assignee, ASSIGNEES, setFilter("assignee")),
      select("Status", state.filters.status, STATUSES, setFilter("status")),
      select("Project", state.filters.project, withCurrent([["", "All projects"], ...projects], state.filters.project), setFilter("project")),
      select("Type", state.filters.type, withCurrent([["", "All types"], ...types], state.filters.type), setFilter("type")),
      select("Sort", state.filters.sort, SORTS, setFilter("sort")),
    );
  };
  const head = h(
    "form",
    {
      class: "head",
      onsubmit: async (event) => {
        event.preventDefault();
        if (filtering) state.filters = { ...state.filters, text: input.value.trim() };
        else state.jql = input.value.trim() || DEFAULT_JQL;
        input.value = filtering ? state.filters.text : state.jql;
        await apply();
      },
    },
    input,
    h("button", { type: "submit", title: "Search" }, "↵"),
    h(
      "button",
      {
        type: "button",
        class: "mode",
        title: filtering ? "Write JQL instead" : "Use filters instead",
        onclick: async () => {
          if (filtering) state.jql = buildJql(state.filters);
          state.mode = filtering ? "jql" : "filters";
          await saveView();
          listView(true);
        },
      },
      filtering ? "JQL" : "Filters",
    ),
    h("button", { type: "button", title: "Refresh", onclick: () => void load() }, "↻"),
    h("button", { type: "button", title: "Account", onclick: () => accountMenu() }, "⚙"),
  );
  const body = h("div", { class: "list" });
  render = () => {
    const pinned = state.branchIssue;
    fill(
      body,
      state.branchKey ? h("div", { class: "section" }, `Current branch · ${state.branchKey}`) : null,
      state.branchKey ? (pinned ? issueRow(pinned, true) : h("button", { type: "button", class: "issue pinned", onclick: () => void detailView(state.branchKey) }, h("span", { class: "key" }, state.branchKey), h("span", { class: "muted small" }, " open"))) : null,
      state.error ? h("p", { class: "error", role: "alert" }, state.error) : null,
      state.loading && !state.issues.length ? h("p", { class: "muted" }, "Loading…") : null,
      !state.loading && !state.error && !state.issues.length ? h("p", { class: "muted" }, "No issues match this search.") : null,
      state.issues.map((issue) => issueRow(issue)),
      state.next ? h("button", { type: "button", class: "more", disabled: state.loading, onclick: () => void load(true) }, state.loading ? "Loading…" : "Load more") : null,
    );
  };
  show(h("div", { class: "top" }, head, filtering ? filterRow : null), body);
  if (filtering) {
    drawFilters();
    void loadOptions(drawFilters);
  }
  render();
  if (refresh || !state.issues.length) void load();
}

function accountMenu() {
  show(
    h(
      "div",
      { class: "setup" },
      h("h1", {}, "Jira account"),
      h("p", { class: "muted" }, `${state.config.email} on ${state.api.origin}`),
      h(
        "div",
        { class: "row" },
        h("button", { type: "button", onclick: () => setupView() }, "Change…"),
        h(
          "button",
          {
            type: "button",
            class: "danger",
            onclick: async () => {
              await muxy.storage.delete("config");
              Object.assign(state, { api: null, config: null, options: null, issues: [], next: null });
              setupView();
            },
          },
          "Sign out",
        ),
        h("button", { type: "button", onclick: () => void listView() }, "Back"),
      ),
    ),
  );
}

async function detailView(key) {
  render = () => {};
  const back = h("button", { type: "button", onclick: () => void listView() }, "← Issues");
  show(h("div", { class: "head" }, back), h("p", { class: "muted pad" }, `Loading ${key}…`));
  let issue;
  let transitions = [];
  try {
    [issue, transitions] = await Promise.all([state.api.issue(key), state.api.transitions(key).catch(() => [])]);
  } catch (err) {
    show(h("div", { class: "head" }, back), h("p", { class: "error pad", role: "alert" }, message(err)));
    return;
  }
  const status = h("p", { class: "error", role: "alert" });
  const move = h(
    "select",
    {
      "aria-label": "Move to",
      onchange: async () => {
        if (!move.value) return;
        move.disabled = true;
        try {
          await state.api.transition(key, move.value);
          state.issues = [];
          await detailView(key);
        } catch (err) {
          status.textContent = message(err);
          move.disabled = false;
          move.value = "";
        }
      },
    },
    h("option", { value: "" }, transitions.length ? "Move to…" : "No transitions"),
    transitions.map((t) => h("option", { value: t.id }, t.name)),
  );
  const reply = h("textarea", { rows: "3", placeholder: "Add a comment…" });
  const send = h(
    "button",
    {
      type: "button",
      class: "primary",
      onclick: async () => {
        if (!reply.value.trim()) return;
        send.disabled = true;
        try {
          await state.api.comment(key, reply.value);
          await detailView(key);
        } catch (err) {
          status.textContent = message(err);
          send.disabled = false;
        }
      },
    },
    "Comment",
  );
  show(
    h("div", { class: "head" }, back, h("span", { class: "spacer" }), h("button", { type: "button", onclick: () => void openInBrowser(key) }, "Open in Jira ↗")),
    h(
      "article",
      { class: "detail" },
      h("div", { class: "issue-top" }, h("span", { class: "key" }, issue.key), h("span", { class: "muted small" }, issue.type), statusChip(issue)),
      h("h1", {}, issue.summary),
      h(
        "dl",
        {},
        [
          ["Assignee", issue.assignee || "Unassigned"],
          ["Reporter", issue.reporter],
          ["Priority", issue.priority],
          ["Updated", when(issue.updated)],
          ["Labels", issue.labels.join(", ")],
        ]
          .filter(([, value]) => value)
          .map(([label, value]) => [h("dt", {}, label), h("dd", {}, value)]),
        issue.custom.map(({ label, value }) => [h("dt", {}, label), h("dd", { class: "text" }, value)]),
      ),
      h("div", { class: "row" }, move),
      status,
      h("h2", {}, "Description"),
      h("div", { class: "text" }, issue.description || h("span", { class: "muted" }, "No description.")),
      h("h2", {}, `Comments (${issue.comments.length})`),
      issue.comments.map((c) => h("div", { class: "comment" }, h("div", { class: "muted small" }, `${c.author} · ${when(c.created)}`), h("div", { class: "text" }, c.body))),
      reply,
      h("div", { class: "row" }, send),
    ),
  );
}

async function start() {
  try {
    const [config, view] = await Promise.all([muxy.storage.get("config"), muxy.storage.get("view")]);
    if (view?.mode === "jql" || view?.mode === "filters") state.mode = view.mode;
    if (view?.filters && typeof view.filters === "object") state.filters = { ...DEFAULT_FILTERS, ...view.filters };
    if (typeof view?.jql === "string" && view.jql.trim()) state.jql = view.jql;
    if (config?.site && config?.email && config?.token) {
      state.config = config;
      state.api = client(config, fetcher);
      return listView(true);
    }
  } catch (err) {
    return setupView(message(err));
  }
  setupView();
}

void start();
