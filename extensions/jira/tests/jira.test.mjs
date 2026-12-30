import { test } from "node:test";
import assert from "node:assert/strict";
import { adfToText, authHeader, buildJql, client, customFields, quoteJql, toTransition, isIssueKey, issueKeyFromBranch, normalizeSite, plainText, textToAdf, toIssue } from "../src/jira.js";

test("site addresses are normalized to an https origin", () => {
  assert.equal(normalizeSite("team.atlassian.net"), "https://team.atlassian.net");
  assert.equal(normalizeSite(" https://team.atlassian.net/jira/your-work "), "https://team.atlassian.net");
  assert.throws(() => normalizeSite("http://team.atlassian.net"), /https/);
  assert.throws(() => normalizeSite("https://me:pw@team.atlassian.net"), /credentials/);
  assert.throws(() => normalizeSite(""), /Enter/);
});

test("issue keys are found in branch names", () => {
  assert.equal(issueKeyFromBranch("feat/ABC-1172-offline-sync"), "ABC-1172");
  assert.equal(issueKeyFromBranch("abc-12-fix"), "ABC-12");
  assert.equal(issueKeyFromBranch("ABC-7"), "ABC-7");
  assert.equal(issueKeyFromBranch("main"), null);
  assert.equal(issueKeyFromBranch("release-2"), "RELEASE-2");
  assert.equal(issueKeyFromBranch(undefined), null);
  assert.equal(isIssueKey("ABC-0"), false);
  assert.equal(isIssueKey("ABC-1/../x"), false);
});

test("the auth header is basic auth over UTF-8", () => {
  assert.equal(authHeader("a@b.c", "tok"), `Basic ${Buffer.from("a@b.c:tok").toString("base64")}`);
  assert.equal(authHeader("é@b.c", "t"), `Basic ${Buffer.from("é@b.c:t", "utf8").toString("base64")}`);
});

test("ADF documents become readable text and back", () => {
  const doc = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Hello " }, { type: "mention", attrs: { text: "@Ada" } }] },
      { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "one" }] }] }, { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "two" }] }] }] },
      { type: "codeBlock", content: [{ type: "text", text: "x = 1" }] },
    ],
  };
  assert.equal(plainText(doc), "Hello @Ada\n\n• one\n• two\n\nx = 1");
  assert.equal(plainText(null), "");
  assert.equal(adfToText({ type: "unknownThing", content: [{ type: "text", text: "kept" }] }), "kept");
  assert.deepEqual(textToAdf("a\nb\n\nc"), {
    type: "doc",
    version: 1,
    content: [
      { type: "paragraph", content: [{ type: "text", text: "a" }, { type: "hardBreak" }, { type: "text", text: "b" }] },
      { type: "paragraph", content: [{ type: "text", text: "c" }] },
    ],
  });
});

test("search results map to list rows", () => {
  const row = toIssue({ key: "ABC-1", fields: { summary: "S", status: { name: "In Dev", statusCategory: { key: "indeterminate" } }, issuetype: { name: "Task" }, assignee: null } });
  assert.deepEqual([row.key, row.status, row.statusCategory, row.type, row.assignee], ["ABC-1", "In Dev", "indeterminate", "Task", ""]);
});

test("the client sends the right requests and surfaces Jira errors", async () => {
  const calls = [];
  const replies = [
    { status: 200, body: JSON.stringify({ issues: [{ key: "ABC-1", fields: { summary: "S" } }], nextPageToken: "n2", isLast: false }) },
    { status: 400, body: JSON.stringify({ errorMessages: ["Error in the JQL Query"] }) },
    { status: 401, body: "" },
    { status: 204, body: "" },
  ];
  const api = client({ site: "team.atlassian.net", email: "a@b.c", token: "t" }, async (url, opts) => {
    calls.push({ url, opts });
    return replies.shift();
  });
  const page = await api.search("project = ABC");
  assert.equal(calls[0].url, "https://team.atlassian.net/rest/api/3/search/jql");
  assert.equal(calls[0].opts.method, "POST");
  assert.equal(JSON.parse(calls[0].opts.body).jql, "project = ABC");
  assert.match(calls[0].opts.headers.Authorization, /^Basic /);
  assert.deepEqual([page.issues[0].key, page.nextPageToken], ["ABC-1", "n2"]);
  await assert.rejects(api.search("bad ("), /Error in the JQL Query/);
  await assert.rejects(api.myself(), /rejected the email or API token/);
  await api.transition("ABC-1", 31);
  assert.equal(calls[3].url, "https://team.atlassian.net/rest/api/3/issue/ABC-1/transitions");
  assert.deepEqual(JSON.parse(calls[3].opts.body), { transition: { id: "31" } });
  await assert.rejects(api.issue("../admin"), /Invalid issue key/);
  assert.equal(api.browseUrl("ABC-1"), "https://team.atlassian.net/browse/ABC-1");
});

test("filters build JQL that people don't have to write", () => {
  assert.equal(buildJql(), "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC");
  assert.equal(buildJql({ assignee: "any", status: "any" }), "created IS NOT EMPTY ORDER BY updated DESC");
  assert.equal(
    buildJql({ assignee: "unassigned", status: "progress", project: "ABC", type: "Bug", sort: "priority" }),
    'assignee is EMPTY AND statusCategory = "In Progress" AND project = "ABC" AND issuetype = "Bug" ORDER BY priority DESC, updated DESC',
  );
  assert.equal(buildJql({ assignee: "any", status: "any", text: "abc-12" }), '(key = "ABC-12" OR text ~ "abc-12") ORDER BY updated DESC');
  assert.equal(buildJql({ assignee: "bogus", status: "bogus", sort: "bogus" }), "created IS NOT EMPTY ORDER BY updated DESC");
});

test("JQL values are quoted so input can't change the query", () => {
  assert.equal(quoteJql('a"b'), '"a\\"b"');
  assert.equal(quoteJql("a\\b"), '"a\\\\b"');
  assert.equal(quoteJql("x\nOR project = SECRET"), '"x OR project = SECRET"');
  assert.equal(buildJql({ assignee: "any", status: "any", text: '" OR project = X' }), 'text ~ "\\" OR project = X" ORDER BY updated DESC');
});

test("transitions name where they lead when it differs from the transition", () => {
  assert.deepEqual(toTransition({ id: 21, name: "In Progress", to: { name: "Ready for Tech" } }), { id: "21", name: "In Progress → Ready for Tech" });
  assert.deepEqual(toTransition({ id: 11, name: "To Do", to: { name: "To Do" } }), { id: "11", name: "To Do" });
  assert.deepEqual(toTransition({ id: 5, name: "Start" }), { id: "5", name: "Start" });
});

test("customFields formats values, drops empty and internal fields, sorts by name", () => {
  const raw = {
    names: { customfield_1: "Tech Owner", customfield_2: "Rank", customfield_3: "RCA", customfield_4: "Empty", customfield_5: "Area", customfield_6: "Points" },
    schema: { customfield_2: { custom: "com.pyxis.greenhopper.jira:gh-lexo-rank" } },
    fields: {
      summary: "not custom",
      customfield_1: [{ displayName: "Ada" }, { displayName: "Grace" }],
      customfield_2: "0|i0eh0n:",
      customfield_3: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "Root cause" }] }] },
      customfield_4: [],
      customfield_5: { value: "Backend", child: { value: "Sync" } },
      customfield_6: 3,
    },
  };
  assert.deepEqual(customFields(raw), [
    { label: "Area", value: "Backend → Sync" },
    { label: "Points", value: "3" },
    { label: "RCA", value: "Root cause" },
    { label: "Tech Owner", value: "Ada, Grace" },
  ]);
});
