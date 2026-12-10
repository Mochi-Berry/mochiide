/*
 * sessionContext.js — who a request belongs to.
 *
 * Every route handler works on a context, never on module state:
 *   owner  -> E:/mochiide/projects + ide/.ide   (the existing deploy state)
 *   guest  -> <hotspot root>/devices/<id>/{workspace,.ide}
 *
 * A guest context is built from its own workspace store and its own repl
 * service, so files, terminals, buffers and history cannot leak between
 * devices or into the owner's tree.
 */
import { createWorkspaceStore, OWNER_PROJECTS_ROOT, workspaceStore } from "./workspaceService.js";
import { createReplService, ownerRepl, DEFAULT_REPL_CWD } from "./mbjsReplService.js";
import { IDE_ROOT, WORKSPACE_ROOT } from "./paths.js";

export const OWNER_CONTEXT = {
  kind: "owner",
  id: "owner",
  label: "Owner workspace",
  stateRoot: WORKSPACE_ROOT,
  ideRoot: IDE_ROOT,
  projectsRoot: OWNER_PROJECTS_ROOT,
  workspaceRoot: IDE_ROOT,
  workspace: workspaceStore,
  repl: ownerRepl,
  hotspot: null
};

export function createGuestContext({ deviceId, hotspotRoot, port = null, ideRoot = null }) {
  const root = `${String(hotspotRoot).replace(/\\/g, "/").replace(/\/+$/, "")}/devices/${deviceId}`;
  /* The store's project directory is <root>/workspace, so a guest's files are
   * <root>/workspace/<file> — never inside the owner's projects tree. */
  const workspaceRoot = `${root}/workspace`;
  const short = String(deviceId).replace(/[^A-Za-z0-9]/g, "").slice(-6) || "guest";

  return {
    kind: "guest",
    id: deviceId,
    label: `Device ${short}`,
    stateRoot: root,
    ideRoot: ideRoot || `${root}/.ide`,
    projectsRoot: root,
    workspaceRoot,
    port,
    workspace: createWorkspaceStore({
      projectsRoot: root,
      projectName: "workspace",
      seedProjects: false,
      persist: true
    }),
    repl: createReplService({ defaultCwd: workspaceRoot, idPrefix: `g${short}` }),
    hotspot: { deviceId, port, root }
  };
}

export { DEFAULT_REPL_CWD };
