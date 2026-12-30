# Jira for Muxy

Browse, update and comment on Jira Cloud issues from a Muxy side panel, using
the Jira REST API v3.

![Jira panel](assets/screenshot-1.png)

## Features

- **Filters, no JQL needed.** Pick assignee (me, unassigned, anyone), status
  (open, to do, in progress, done, any), project, issue type and sort order.
  The text box searches issue text or jumps to an issue key.
- **JQL mode.** Toggle **JQL** to write a query yourself. The query built from
  your filters carries over, so you can start from it.
- **Current branch issue.** When your git branch contains an issue key (for
  example `feat/ABC-123-offline-sync`), that issue is pinned at the top.
- **Issue detail.** Assignee, reporter, priority, labels, every non-empty custom
  field (tech owner, QA owner, product owner and so on), the description and
  comments.
- **Move through the workflow.** The **Move to…** menu lists the issue's
  transitions, with the destination status when it differs from the name.
- **Comment** from the panel, and **Open in Jira** in a Muxy browser tab.

Filters and the JQL query are remembered between sessions.

## Setup

1. Create an API token at
   [id.atlassian.com → Security → API tokens](https://id.atlassian.com/manage-profile/security/api-tokens).
2. Open the panel (topbar icon or **Jira: Toggle Panel**).
3. Enter your site (`https://your-team.atlassian.net`), your Atlassian email and
   the token. The extension checks them against `/rest/api/3/myself` before
   saving, so a wrong token never replaces working credentials.
4. Muxy asks once for permission to reach your site. Choose **Allow & Remember**.

Use ⚙ to change the account or sign out.

The token is stored in Muxy's per-extension storage on your machine and is only
sent to the site you entered, over HTTPS.

## Permissions

- `panels:write`: show the panel.
- `tabs:write`: open an issue in a Muxy browser tab.
- `git:read`: read the current branch to find its issue key.
- `storage:read` / `storage:write`: keep your site, credentials, filters and query.
- `notifications:write`: report when an issue can't be opened in the browser tab.

## Limits

- Jira Cloud only. Jira Server and Data Center use a different search API and
  auth.
- The assignee filter offers me, unassigned and anyone. Use JQL mode for other
  people.

## Development

```sh
npm test
npm run build
muxy extension dev . --once
```

This is an unofficial extension, not affiliated with or endorsed by Atlassian.
Jira is a trademark of Atlassian.
