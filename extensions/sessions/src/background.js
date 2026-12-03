// Runs when Muxy starts (and the extension is enabled): offers the session picker.
// Background scripts have no panes/projects API, so a session created from here
// uses the CLI's default directory.
if (setting("showOnLaunch", true) === true) {
  setTimeout(function () {
    try { showSessions({ quiet: true }); }
    catch (error) { /* already reported through a notification */ }
  }, 1500);
}
