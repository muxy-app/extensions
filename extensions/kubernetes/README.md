# Kubernetes for Muxy

A Muxy extension that browses and manages Kubernetes resources through `kubectl`.

- Pick any kubectl **context** and **namespace** (or all namespaces); every call passes `--context` explicitly, so no current-context is required
- **Browse…** opens an in-panel file browser (starting in `~/.kube`, same on macOS, Windows and Linux; no OS dialog unless you choose "Use system file dialog…"), to switch to another kubeconfig; ✕ goes back to the kubectl default. The choice is the `kubeconfig` setting, so the status bar uses it too and you can also edit it in Settings → Extensions
- Tabs for Pods, Deployments, StatefulSets, Services and Nodes, with a filter box
- Pods: status (CrashLoopBackOff, ImagePullBackOff, ...), ready count, restarts, age; Logs, Shell, Describe, YAML, Delete
- Deployments / StatefulSets: Logs, Restart, scale +1 / −1, Describe, YAML
- Services: Port-forward, Describe, YAML
- Nodes: Cordon / Uncordon, Describe, YAML
- Logs, Shell, Describe, YAML and Port-forward open in a terminal tab; Delete, Restart, Scale and Cordon run in the background after a confirmation
- Status bar shows the number of failing pods in the kubectl current-context, with a notification when a pod starts failing

Requires `kubectl` on your `PATH`.

## Install

In Muxy, open Settings → Extensions, choose Load Unpacked, and pick this folder.

## Credits

The Kubernetes logo (`assets/icon.svg`) is the official logo from the
[Kubernetes project](https://github.com/kubernetes/kubernetes/tree/master/logo),
a trademark of The Linux Foundation.
