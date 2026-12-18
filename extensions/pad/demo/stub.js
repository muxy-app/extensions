const DEMO_NOTES = {
  "2026-12-12-1318.md": {
    mtime: 1765531080,
    text: [
      "Sprint planning notes",
      "",
      "- Review open pull requests before standup",
      "- Update the release checklist",
      "- Ask about the staging database refresh",
      "",
      "Ideas",
      "Markdown notes that autosave to a folder,",
      "one file per note.",
      "",
      "Next steps",
      "1. Draft the migration plan",
      "2. Share it with the team",
    ].join("\n"),
  },
  "2026-12-10-0905.md": { mtime: 1765353900, text: "Reading list\n\n- Release engineering notes\n- Testing strategy" },
  "2026-12-04-1642.md": { mtime: 1764862920, text: "Shopping list\n\n- Coffee\n- Notebook" },
};

window.muxy = {
  storage: { get: async () => null, set: async () => {}, delete: async () => {} },
  settings: { get: async () => null },
  exec: async (argv) => {
    const script = argv[2] ?? "";
    const args = argv.slice(4);
    if (script.includes("for f in *.md")) {
      const lines = Object.entries(DEMO_NOTES).map(([name, note]) => `${note.mtime}\t${name}`);
      return { exitCode: 0, stdout: lines.join("\n") + "\n", stderr: "" };
    }
    if (script.startsWith("cat -- ")) {
      const name = args[0].split("/").pop();
      return { exitCode: 0, stdout: DEMO_NOTES[name]?.text ?? "", stderr: "" };
    }
    if (script.startsWith("stat -f %m")) {
      const name = args[0].split("/").pop();
      return { exitCode: 0, stdout: String(DEMO_NOTES[name]?.mtime ?? 0), stderr: "" };
    }
    return { exitCode: 0, stdout: "", stderr: "" };
  },
};
