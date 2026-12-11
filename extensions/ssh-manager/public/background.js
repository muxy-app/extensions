// Kept only in the extension's background process, which ends with Muxy.
let sessionPassword = "";

muxy.events.subscribe("extension.ssh-manager.session-set", ({ password }) => {
  sessionPassword = typeof password === "string" ? password : "";
});

muxy.events.subscribe("extension.ssh-manager.session-clear", () => {
  sessionPassword = "";
});

muxy.events.subscribe("extension.ssh-manager.session-request", ({ requestId }) => {
  if (typeof requestId !== "string") return;
  muxy.events.emit("extension.ssh-manager.session-response", { requestId, password: sessionPassword });
});
