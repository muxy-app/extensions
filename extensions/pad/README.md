# Pad

Global right-side notes pad that auto-saves Markdown notes to a folder.

The folder is the `notesFolder` setting (Settings -> Extensions -> Pad), default `~/Documents/Pad`. A leading `~` is
the home folder. Changing it needs the extension to be disabled and enabled again, and notes in the old folder stay there.

```bash
npm install
npm test
npm run build
npm run install-ext   # copies dist/ to ~/Library/Application Support/Muxy 2/extensions/pad
```

Then enable the extension in Muxy (Settings -> Extensions). Extensions start disabled, and the first
`zsh` run asks for an exec permission.
