# Markdown Preview

A clean, light Markdown preview tab for `.md` and `.markdown` files in Muxy.

- GitHub-flavored Markdown: tables, task lists, fenced code blocks
- Fixed light palette, independent of the Muxy theme
- Reloads when the file changes
- Relative links to other Markdown files open in a new preview tab
- HTML in documents is sanitized with DOMPurify

## Permissions

| Permission | Why |
|------------|-----|
| `files:read` | Read the Markdown file being previewed |
| `tabs:write` | Set the tab title and open linked Markdown files |

## Limitations

- Relative image paths are not resolved.
- External links and in-page anchors do nothing.
- No table of contents and no syntax highlighting.

## Development

```bash
npm install
npm test
npm run build
npm run install-ext   # copies dist/ into Muxy's extensions folder
```
