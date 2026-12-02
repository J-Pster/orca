import type { FolderWorkspaceCreateResult } from '../../../shared/folder-workspaces/folder-workspace-create'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../shared/project/groups/project-group-types'
import type { RepoWorkspaceMember } from '../../../shared/project/groups/project-group-repo-workspaces'
import { FolderWorkspaceCreateRefusedError } from '../../project-groups/folder-workspace-create-refusal'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { RuntimeGroupFolderCreateInput } from '../workspaces/creation/runtime-group-folder-setup'
import type { RuntimeProjectGroupDependencies } from './runtime-project-group-contract'
import {
  createRepoWorkspaceFolder,
  createRepoWorkspaceMember,
  createRepoWorkspaceMembers,
  planRepoWorkspace,
  planRepoWorkspaceAddition,
  removeEmptyRepoWorkspaceFolder
} from './repo-workspace-creation'

const STARTUP_WARNING = 'Setup or the agent could not start. Open the workspace and try again.'

/** A new folder from the group's template, one worktree per picked project inside it, then setup. */
export async function createRepoWorkspace(
  deps: RuntimeProjectGroupDependencies,
  input: RuntimeGroupFolderCreateInput,
  group: ProjectGroup,
  store: RuntimeStore
): Promise<FolderWorkspaceCreateResult> {
  const createFolder = store.createFolderWorkspace?.bind(store)
  const worktrees = deps.managedWorktrees
  if (!createFolder || !store.removeFolderWorkspace || !worktrees) {
    throw new FolderWorkspaceCreateRefusedError('runtime_unavailable')
  }
  const plan = planRepoWorkspace(store, group, {
    name: input.name,
    folderPath: input.folderPath,
    repoIds: input.repoIds ?? []
  })
  await createRepoWorkspaceFolder(plan.folderPath)
  const { terminalImageViewerSupported: _viewer, repoIds: _repoIds, ...createInput } = input
  let workspace: FolderWorkspace | undefined
  let members: RepoWorkspaceMember[]
  try {
    const { createFolderWorkspaceWithPluginHooks } =
      await import('../../plugins/hooks/workspace-create-plugin-hook')
    workspace = await createFolderWorkspaceWithPluginHooks(createInput, (request) =>
      createFolder({
        ...request,
        folderPath: plan.folderPath,
        repoWorkspace: { branch: plan.branch },
        creatorProvenance: request.creatorProvenance ?? { kind: 'host' }
      })
    )
    members = await createRepoWorkspaceMembers(worktrees, workspace, plan.repos)
  } catch (error) {
    if (workspace) {
      store.removeFolderWorkspace(workspace.id)
    }
    await removeEmptyRepoWorkspaceFolder(plan.folderPath)
    throw error
  }
  input.onWorkspaceCreated?.(`folder:${workspace.id}`)
  deps.notifyReposChanged()
  try {
    const finished = await deps.finishFolderCreation?.(
      { ...input, repoWorkspaceMembers: members },
      group,
      workspace
    )
    return finished ?? { folderWorkspace: workspace }
  } catch (error) {
    console.warn('[hooks] repo workspace startup failed:', error)
    return { folderWorkspace: workspace, warning: STARTUP_WARNING }
  }
}

/** Adds one more project to a multi-repo workspace, then runs the group's setup again for it. */
export async function addRepoToRepoWorkspace(
  deps: RuntimeProjectGroupDependencies,
  folderWorkspaceId: string,
  repoId: string,
  options: { runSetup?: boolean }
): Promise<{ member: RepoWorkspaceMember; warning?: string }> {
  const store = deps.getStore()
  const worktrees = deps.managedWorktrees
  if (!store || !worktrees) {
    throw new Error('runtime_unavailable')
  }
  const workspace = store.getFolderWorkspaces?.().find((entry) => entry.id === folderWorkspaceId)
  if (!workspace?.repoWorkspace) {
    throw new Error('Projects can be added only to a multi-repo workspace.')
  }
  const group = store.getProjectGroups?.().find((entry) => entry.id === workspace.projectGroupId)
  if (!group) {
    throw new Error('folder_workspace_project_group_not_found')
  }
  const repo = await planRepoWorkspaceAddition(store, group, workspace, repoId)
  const { worktreeId: _id, ...member } = await createRepoWorkspaceMember(worktrees, workspace, repo)
  deps.notifyReposChanged()
  if (!options.runSetup) {
    return { member }
  }
  const { runRepoWorkspaceSetup } = await import('./repo-workspace-setup')
  const warning = await runRepoWorkspaceSetup(store, group, workspace, member.repo)
  return warning ? { member, warning } : { member }
}
