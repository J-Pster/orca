import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../shared/project/groups/project-group-types'
import { repoWorkspaceHookEnv } from '../../../shared/project/groups/project-group-repo-workspaces'
import { projectGroupHookOwner } from '../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { getEffectiveHooks, runHook } from '../../workspace-hooks/hooks'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { listRepoWorkspaceCheckouts } from './repo-workspace-deletion'

/** Runs the group's setup again after a project joined the workspace; returns a warning on failure. */
export async function runRepoWorkspaceSetup(
  store: RuntimeStore,
  group: ProjectGroup,
  workspace: FolderWorkspace,
  addedRepo: string
): Promise<string | undefined> {
  const owner = projectGroupHookOwner(group)
  const hooks = owner ? getEffectiveHooks(owner) : null
  if (!owner || !hooks?.scripts.setup) {
    return undefined
  }
  const members = (await listRepoWorkspaceCheckouts(store, workspace)).map(
    ({ repo, path, branch, base }) => ({ repo, path, branch, base })
  )
  const result = await runHook('setup', workspace.folderPath, owner, owner.path, undefined, {
    identity: {
      worktreeId: folderWorkspaceKey(workspace.id),
      displayName: workspace.name,
      workspacePath: workspace.folderPath,
      extraEnv: repoWorkspaceHookEnv(workspace.folderPath, members, { added: addedRepo })
    },
    hooks
  })
  if (result.success) {
    return undefined
  }
  console.warn(`[hooks] setup failed after adding ${addedRepo}:`, result.output)
  return `The worktree was added, but the group's setup failed: ${result.output.trim().slice(-500)}`
}
