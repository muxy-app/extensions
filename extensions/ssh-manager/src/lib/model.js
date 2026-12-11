export const emptyVault = () => ({ schemaVersion: 1, clients: [], openSessions: [] });
export const makeId = () => crypto.randomUUID();

export function normalizeConnection(input = {}) {
  return {
    id: input.id || makeId(), label: String(input.label || "").trim(), host: String(input.host || "").trim(),
    remoteDirectory: String(input.remoteDirectory || "").trim(),
    port: Number(input.port || 22), username: String(input.username || "").trim(),
    authMethod: input.authMethod === "identity" ? "identity" : "password",
    password: String(input.password || ""), identityFile: String(input.identityFile || "").trim(),
    keyPassphrase: String(input.keyPassphrase || ""), favorite: Boolean(input.favorite),
    muxyProjectId: String(input.muxyProjectId || ""), muxyWorkspaceId: String(input.muxyWorkspaceId || ""),
    tags: Array.isArray(input.tags) ? input.tags.map(String).map((x) => x.trim()).filter(Boolean) : [],
    notes: String(input.notes || ""), proxyJump: {
      enabled: Boolean(input.proxyJump?.enabled), host: String(input.proxyJump?.host || "").trim(),
      port: Number(input.proxyJump?.port || 22), username: String(input.proxyJump?.username || "").trim(),
      identityFile: String(input.proxyJump?.identityFile || "").trim()
    },
    createdAt: input.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString(),
    lastUsedAt: input.lastUsedAt || null
  };
}

export function listConnections(vault, query = "") {
  const needle = query.trim().toLowerCase();
  return vault.clients.flatMap((client) => client.projects.flatMap((project) =>
    project.connections.map((connection) => ({ client, project, connection }))
  )).filter(({ client, project, connection }) => !needle || [client.name, project.name, connection.label,
    connection.host, connection.username, connection.notes, ...connection.tags].some((value) => String(value).toLowerCase().includes(needle)))
    .sort((a, b) => Number(b.connection.favorite) - Number(a.connection.favorite) ||
      String(b.connection.lastUsedAt || "").localeCompare(String(a.connection.lastUsedAt || "")) ||
      a.connection.label.localeCompare(b.connection.label));
}
