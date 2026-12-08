import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { switchToLinkedProject } from "../src/lib/location.js";

function fakeMuxy(projects, workspaces = []) {
  const switched = [];
  return {
    switched,
    projects: { list: async () => projects, switchTo: async (id) => switched.push(`project:${id}`) },
    workspaces: { list: async () => workspaces, switchTo: async (id) => switched.push(`workspace:${id}`) }
  };
}

describe("linked project fallback", () => {
  it("keeps the current location when the saved project was removed", async () => {
    const muxy = fakeMuxy([{ id: "current" }], [{ id: "saved-workspace" }]);
    assert.equal(await switchToLinkedProject(muxy, { muxyProjectId: "removed", muxyWorkspaceId: "saved-workspace" }), false);
    assert.deepEqual(muxy.switched, []);
  });

  it("switches to the project when its old workspace was removed", async () => {
    const muxy = fakeMuxy([{ id: "saved" }]);
    assert.equal(await switchToLinkedProject(muxy, { muxyProjectId: "saved", muxyWorkspaceId: "removed-workspace" }), true);
    assert.deepEqual(muxy.switched, ["project:saved"]);
  });

  it("switches to a valid workspace and project", async () => {
    const muxy = fakeMuxy([{ id: "saved" }], [{ id: "workspace" }]);
    assert.equal(await switchToLinkedProject(muxy, { muxyProjectId: "saved", muxyWorkspaceId: "workspace" }), true);
    assert.deepEqual(muxy.switched, ["workspace:workspace", "project:saved"]);
  });
});
