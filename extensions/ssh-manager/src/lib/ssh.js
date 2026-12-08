export function shellQuote(value) {
  const text = String(value ?? "");
  if (/^[A-Za-z0-9_@%+=:,./~-]+$/.test(text)) return text;
  return `'${text.replaceAll("'", `'"'"'`)}'`;
}

function validPort(port) {
  const number = Number(port || 22);
  if (!Number.isInteger(number) || number < 1 || number > 65535) throw new Error("Port must be between 1 and 65535");
  return number;
}

function remoteDirectoryCommand(directory) {
  const path = String(directory || "").trim();
  if (!path) return "";
  const location = path === "~" ? '"$HOME"' :
    path.startsWith("~/") ? `"$HOME"/${shellQuote(path.slice(2))}` : shellQuote(path);
  return `cd -- ${location} && exec "\${SHELL:-/bin/sh}" -l`;
}

export function buildSshArgs(connection) {
  const host = String(connection.host || "").trim();
  const username = String(connection.username || "").trim();
  if (!host) throw new Error("Host is required");
  const args = ["ssh", "-p", String(validPort(connection.port))];
  if (connection.authMethod === "identity" && connection.identityFile?.trim()) {
    args.push("-i", connection.identityFile.trim());
  }
  if (connection.proxyJump?.enabled) {
    const proxy = connection.proxyJump;
    if (!proxy.host?.trim()) throw new Error("ProxyJump host is required");
    const jumpHost = proxy.host.trim();
    const jumpPort = validPort(proxy.port);
    const destination = `${proxy.username?.trim() ? `${proxy.username.trim()}@` : ""}${jumpHost}`;
    if (proxy.identityFile?.trim()) {
      // -J cannot specify a separate identity for the jump host. Run the jump
      // connection explicitly; the outer -i still applies only to the target.
      const forwardingHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
      const proxyCommand = ["ssh", "-p", String(jumpPort), "-i", proxy.identityFile.trim(),
        "-W", `${forwardingHost}:${validPort(connection.port)}`, destination].map(shellQuote).join(" ");
      args.push("-o", `ProxyCommand=${proxyCommand.replaceAll("%", "%%")}`);
    } else {
      args.push("-J", `${destination}:${jumpPort}`);
    }
  }
  const startCommand = remoteDirectoryCommand(connection.remoteDirectory);
  if (startCommand) args.push("-t");
  args.push(`${username ? `${username}@` : ""}${host}`);
  if (startCommand) args.push(startCommand);
  return args;
}

export function buildSshCommand(connection) {
  return buildSshArgs(connection).map(shellQuote).join(" ");
}
