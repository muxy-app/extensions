export const DEFAULT_JQL = "assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC";
export const LIST_FIELDS = ["summary", "status", "priority", "issuetype", "updated", "assignee"];
const KEY = /^[A-Z][A-Z0-9_]+-[1-9]\d*$/;
const BRANCH_KEY = /(?:^|[^A-Za-z0-9])([A-Za-z][A-Za-z0-9_]+-[1-9]\d*)(?=$|[^0-9])/;

export const DEFAULT_FILTERS = { assignee: "me", status: "open", project: "", type: "", text: "", sort: "updated" };
const STATUS_JQL = { open: "statusCategory != Done", todo: 'statusCategory = "To Do"', progress: 'statusCategory = "In Progress"', done: "statusCategory = Done" };
const ASSIGNEE_JQL = { me: "assignee = currentUser()", unassigned: "assignee is EMPTY" };
const SORT_JQL = { updated: "updated DESC", created: "created DESC", priority: "priority DESC, updated DESC" };

export const quoteJql = (value) => `"${String(value).replace(/[\\"]/g, (c) => `\\${c}`).replace(/[\r\n]+/g, " ")}"`;

export function buildJql(filters = {}) {
  const f = { ...DEFAULT_FILTERS, ...filters };
  const text = String(f.text ?? "").trim();
  const clauses = [
    ASSIGNEE_JQL[f.assignee],
    STATUS_JQL[f.status],
    f.project ? `project = ${quoteJql(f.project)}` : null,
    f.type ? `issuetype = ${quoteJql(f.type)}` : null,
    text ? (isIssueKey(text.toUpperCase()) ? `(key = ${quoteJql(text.toUpperCase())} OR text ~ ${quoteJql(text)})` : `text ~ ${quoteJql(text)}`) : null,
  ].filter(Boolean);
  const where = clauses.length ? clauses.join(" AND ") : "created IS NOT EMPTY";
  return `${where} ORDER BY ${SORT_JQL[f.sort] ?? SORT_JQL.updated}`;
}

export function normalizeSite(input) {
  const raw = String(input ?? "").trim();
  if (!raw) throw new Error("Enter your Jira site, for example your-team.atlassian.net.");
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new Error("That doesn't look like a Jira site address.");
  }
  if (url.protocol !== "https:") throw new Error("The Jira site must use https.");
  if (url.username || url.password) throw new Error("Leave credentials out of the site address.");
  return url.origin;
}

export function isIssueKey(value) {
  return KEY.test(String(value ?? ""));
}

export function issueKeyFromBranch(branch) {
  const match = String(branch ?? "").match(BRANCH_KEY);
  const key = match?.[1]?.toUpperCase();
  return key && isIssueKey(key) ? key : null;
}

function base64(text) {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function authHeader(email, token) {
  return `Basic ${base64(`${email}:${token}`)}`;
}

function name(value) {
  return String(value?.displayName ?? value?.name ?? "");
}

export function toIssue(raw) {
  const f = raw?.fields ?? {};
  return {
    key: String(raw?.key ?? ""),
    summary: String(f.summary ?? ""),
    status: name(f.status),
    statusCategory: String(f.status?.statusCategory?.key ?? ""),
    type: name(f.issuetype),
    priority: name(f.priority),
    assignee: name(f.assignee),
    updated: String(f.updated ?? ""),
  };
}

export function adfToText(node) {
  if (!node || typeof node !== "object") return "";
  if (node.type === "text") return String(node.text ?? "");
  if (node.type === "hardBreak") return "\n";
  if (node.type === "mention") return String(node.attrs?.text ?? "@someone");
  if (node.type === "emoji") return String(node.attrs?.text ?? node.attrs?.shortName ?? "");
  if (node.type === "inlineCard" || node.type === "blockCard") return String(node.attrs?.url ?? "");
  const children = Array.isArray(node.content) ? node.content : [];
  if (node.type === "bulletList" || node.type === "orderedList") {
    return children.map((item, i) => `${node.type === "orderedList" ? `${i + 1}.` : "•"} ${adfToText(item).trim()}`).join("\n") + "\n\n";
  }
  const inner = children.map(adfToText).join("");
  if (["paragraph", "heading", "codeBlock", "blockquote", "panel", "rule"].includes(node.type)) return `${inner}\n\n`;
  if (node.type === "listItem") return inner.replace(/\n\n$/, "");
  return inner;
}

export const plainText = (adf) => adfToText(adf).replace(/\n{3,}/g, "\n\n").trim();

export function textToAdf(text) {
  const paragraphs = String(text ?? "")
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => ({
      type: "paragraph",
      content: block.split("\n").flatMap((line, i) => [...(i ? [{ type: "hardBreak" }] : []), ...(line ? [{ type: "text", text: line }] : [])]),
    }));
  return { type: "doc", version: 1, content: paragraphs };
}

const HIDDEN_CUSTOM = /lexo-rank|devsummary|gh-sprint-history|servicedesk-sla/;

export function fieldText(value) {
  if (value == null || value === "") return "";
  if (["string", "number", "boolean"].includes(typeof value)) return String(value);
  if (Array.isArray(value)) return value.map(fieldText).filter(Boolean).join(", ");
  if (typeof value !== "object") return "";
  if (value.type === "doc") return plainText(value);
  const own = value.displayName ?? value.value ?? value.name;
  if (own == null) return "";
  return value.child ? `${own} → ${fieldText(value.child)}` : String(own);
}

export function customFields(raw) {
  const f = raw?.fields ?? {};
  return Object.keys(f)
    .filter((id) => id.startsWith("customfield_") && !HIDDEN_CUSTOM.test(String(raw?.schema?.[id]?.custom ?? "")))
    .map((id) => ({ label: String(raw?.names?.[id] ?? id), value: fieldText(f[id]) }))
    .filter((field) => field.value)
    .sort((a, b) => a.label.localeCompare(b.label));
}

export function toDetail(raw) {
  const f = raw?.fields ?? {};
  return {
    ...toIssue(raw),
    custom: customFields(raw),
    reporter: name(f.reporter),
    created: String(f.created ?? ""),
    labels: Array.isArray(f.labels) ? f.labels.map(String) : [],
    description: plainText(f.description),
    comments: (f.comment?.comments ?? []).map((c) => ({ id: String(c.id), author: name(c.author) || "Someone", created: String(c.created ?? ""), body: plainText(c.body) })),
  };
}

export function toTransition(raw) {
  const name = String(raw?.name ?? "").trim();
  const to = String(raw?.to?.name ?? "").trim();
  return { id: String(raw?.id ?? ""), name: to && to.toLowerCase() !== name.toLowerCase() ? `${name} → ${to}` : name };
}

function errorText(status, body) {
  try {
    const data = JSON.parse(body);
    const messages = [...(data.errorMessages ?? []), ...Object.values(data.errors ?? {})].filter(Boolean);
    if (messages.length) return messages.join(" ");
  } catch {}
  if (status === 401) return "Jira rejected the email or API token.";
  if (status === 403) return "Your Jira account can't do that.";
  if (status === 404) return "Jira couldn't find that.";
  return `Jira answered with status ${status}.`;
}

export function client({ site, email, token }, fetcher) {
  const origin = normalizeSite(site);
  const headers = { Authorization: authHeader(email, token), Accept: "application/json", "Content-Type": "application/json" };
  async function call(method, path, body) {
    const res = await fetcher(`${origin}${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}), timeoutMs: 30000 });
    if (res.status < 200 || res.status >= 300) throw new Error(errorText(res.status, res.body));
    return res.body ? JSON.parse(res.body) : null;
  }
  const issuePath = (key) => {
    if (!isIssueKey(key)) throw new Error("Invalid issue key.");
    return `/rest/api/3/issue/${encodeURIComponent(key)}`;
  };
  return {
    origin,
    browseUrl: (key) => `${origin}/browse/${encodeURIComponent(key)}`,
    myself: () => call("GET", "/rest/api/3/myself"),
    async projects() {
      const data = await call("GET", "/rest/api/3/project/search?maxResults=100&orderBy=name");
      return (data?.values ?? []).map((p) => ({ key: String(p.key), name: String(p.name ?? p.key) }));
    },
    async issueTypes() {
      const data = await call("GET", "/rest/api/3/issuetype");
      return [...new Set((Array.isArray(data) ? data : []).filter((t) => !t.subtask).map((t) => String(t.name ?? "")).filter(Boolean))].sort();
    },
    async search(jql, nextPageToken) {
      const data = await call("POST", "/rest/api/3/search/jql", { jql, maxResults: 50, fields: LIST_FIELDS, ...(nextPageToken ? { nextPageToken } : {}) });
      return { issues: (data?.issues ?? []).map(toIssue), nextPageToken: data?.isLast ? null : data?.nextPageToken ?? null };
    },
    issue: async (key) => toDetail(await call("GET", `${issuePath(key)}?fields=*all&expand=names,schema`)),
    transitions: async (key) => ((await call("GET", `${issuePath(key)}/transitions`))?.transitions ?? []).map(toTransition),
    transition: (key, id) => call("POST", `${issuePath(key)}/transitions`, { transition: { id: String(id) } }),
    comment: (key, text) => call("POST", `${issuePath(key)}/comment`, { body: textToAdf(text) }),
  };
}
