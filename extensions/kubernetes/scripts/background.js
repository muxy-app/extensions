// Watches the kubectl current-context and shows how many pods are unhealthy
// in the status bar. Notifies when a pod starts failing.
let previous = null;

function isBad(pod) {
  const phase = pod.status && pod.status.phase;
  if (phase === "Failed") return true;
  const statuses = ((pod.status && pod.status.containerStatuses) || []);
  return statuses.some(c => {
    const w = c.state && c.state.waiting;
    return w && /CrashLoopBackOff|ImagePullBackOff|ErrImagePull|CreateContainerConfigError|CreateContainerError/.test(w.reason || "");
  });
}

function kubectl(args) {
  const file = muxy.settings.get("kubeconfig");
  return ["kubectl"].concat(file ? ["--kubeconfig", file] : [], args);
}

function refresh() {
  try {
    const ctx = muxy.exec(kubectl(["config", "current-context"]), { timeoutMs: 10000 });
    if (ctx.exitCode !== 0 || !ctx.stdout.trim()) {
      muxy.statusbar.set({ id: "health", text: "K8s" });
      previous = null;
      return;
    }
    const result = muxy.exec(kubectl(["get", "pods", "-A", "-o", "json", "--request-timeout=10s"]), { timeoutMs: 30000 });
    if (result.exitCode !== 0) throw new Error((result.stderr || "kubectl failed").trim());
    const pods = JSON.parse(result.stdout).items || [];
    const bad = pods.filter(isBad);
    const keys = new Set(bad.map(p => p.metadata.namespace + "/" + p.metadata.name));
    muxy.statusbar.set({ id: "health", text: bad.length ? bad.length + " failing" : pods.length + " pods" });
    if (previous && muxy.settings.get("notifyChanges") !== false) {
      for (const key of keys) {
        if (!previous.has(key)) muxy.notifications.notify({ title: "Kubernetes: pod failing", body: key + " (" + ctx.stdout.trim() + ")" });
      }
    }
    previous = keys;
  } catch (error) {
    muxy.statusbar.set({ id: "health", text: "K8s ?" });
    console.error(String(error));
  }
}

refresh();
setInterval(refresh, 30000);
