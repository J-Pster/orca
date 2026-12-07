import type { FolderWorkspaceCreateResult } from '../../../shared/folder-workspaces/folder-workspace-create'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../shared/project/groups/project-group-types'
import type { RepoWorkspaceMember } from '../../../shared/project/groups/project-group-repo-workspaces'
import { FolderWorkspaceCreateRefusedError } from '../../project-groups/folder-workspace-create-refusal'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { RuntimeGroupFolderCreateInput } from '../workspaces/creation/runtime-group-folder-setup'
import type {
  RepoWorkspaceWorktrees,
  RuntimeProjectGroupDependencies
} from './runtime-project-group-contract'
import type { ArchiveHookOverride } from '../../../shared/worktree/removal/archive-hook-removal-gate'
import { repoWorkspaceHookEnv } from '../../../shared/project/groups/project-group-repo-workspaces'
import { projectGroupHookOwner } from '../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { repoWorkspaceWorkRefusal } from '../../../shared/project/groups/repo-workspace-removal-refusal'
import { gateFolderWorkspaceRemovalOnArchiveHook } from '../../workspaces/removal/folder-workspace-archive-hook'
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
  input.onProgress?.({ phase: 'creating-folder' })
  await createRepoWorkspaceFolder(plan.folderPath)
  const {
    terminalImageViewerSupported: _viewer,
    repoIds: _repoIds,
    creationId: _creationId,
    onProgress: _onProgress,
    ...createInput
  } = input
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
    members = await createRepoWorkspaceMembers(worktrees, workspace, plan.repos, (done, total) =>
      input.onProgress?.({ phase: 'creating-worktrees', done, total })
    )
  } catch (error) {
    if (workspace) {
      store.removeFolderWorkspace(workspace.id)
    }
    await removeEmptyRepoWorkspaceFolder(plan.folderPath)
    throw error
  }
  input.onWorkspaceCreated?.(`folder:${workspace.id}`)
  deps.notifyReposChanged()
  input.onProgress?.({ phase: 'running-setup', folderWorkspaceId: workspace.id })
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

function resolveRepoWorkspace(
  deps: RuntimeProjectGroupDependencies,
  folderWorkspaceId: string
): {
  store: RuntimeStore
  worktrees: RepoWorkspaceWorktrees
  workspace: FolderWorkspace
  group: ProjectGroup
} {
  const store = deps.getStore()
  const worktrees = deps.managedWorktrees
  if (!store || !worktrees) {
    throw new Error('runtime_unavailable')
  }
  const workspace = store.getFolderWorkspaces?.().find((entry) => entry.id === folderWorkspaceId)
  if (!workspace?.repoWorkspace) {
    throw new Error('Projects can be added or removed only in a multi-repo workspace.')
  }
  const group = store.getProjectGroups?.().find((entry) => entry.id === workspace.projectGroupId)
  if (!group) {
    throw new Error('folder_workspace_project_group_not_found')
  }
  return { store, worktrees, workspace, group }
}

/** Adds one more project to a multi-repo workspace (ProjectGroup or TaskFolder), then runs setup. */
export async function addRepoToRepoWorkspace(
  deps: RuntimeProjectGroupDependencies,
  folderWorkspaceId: string,
  repoId: string,
  options: { runSetup?: boolean }
): Promise<{ member: RepoWorkspaceMember; warning?: string }> {
  const store = deps.getStore()
  if (store?.getWorktreeMeta?.(folderWorkspaceId)?.taskFolderRoot) {
    const { addRepoToTaskFolderWorkspace } =
      await import('../workspaces/task-folder/task-folder-member-membership')
    const result = await addRepoToTaskFolderWorkspace(store, folderWorkspaceId, repoId)
    deps.notifyReposChanged()
    return result
  }
  const { worktrees, workspace, group } = resolveRepoWorkspace(deps, folderWorkspaceId)
  const repo = await planRepoWorkspaceAddition(store!, group, workspace, repoId)
  const { worktreeId: _id, ...member } = await createRepoWorkspaceMember(worktrees, workspace, repo)
  deps.notifyReposChanged()
  if (!options.runSetup) {
    return { member }
  }
  const { runRepoWorkspaceSetup } = await import('./repo-workspace-setup')
  const warning = await runRepoWorkspaceSetup(store!, group, workspace, member.repo)
  return warning ? { member, warning } : { member }
}

/**
 * Takes one project out of a multi-repo workspace: refuses while its checkout holds work not in
 * its base (unless `force` discards it), runs the group's archive for that project, then removes
 * its worktree and branch.
 */
export async function removeRepoFromRepoWorkspace(
  deps: RuntimeProjectGroupDependencies,
  folderWorkspaceId: string,
  repoId: string,
  options: { runHooks?: boolean; allowFailedArchiveHook?: boolean; force?: boolean }
): Promise<{ member: RepoWorkspaceMember; archiveHookOverride?: ArchiveHookOverride }> {
  const existingStore = deps.getStore()
  if (existingStore?.getWorktreeMeta?.(folderWorkspaceId)?.taskFolderRoot) {
    const { removeRepoFromTaskFolderWorkspace } =
      await import('../workspaces/task-folder/task-folder-member-membership')
    const result = await removeRepoFromTaskFolderWorkspace(
      existingStore,
      folderWorkspaceId,
      repoId,
      {
        force: options.force
      }
    )
    deps.notifyReposChanged()
    return result
  }
  const { store, worktrees, workspace, group } = resolveRepoWorkspace(deps, folderWorkspaceId)
  const deletion = await import('./repo-workspace-deletion')
  const checkouts = await deletion.listRepoWorkspaceCheckouts(store, workspace)
  const checkout = checkouts.find((entry) => entry.repoId === repoId)
  if (!checkout) {
    throw new Error('That project has no worktree in this workspace. Nothing was removed.')
  }
  const reasons = options.force ? [] : await deletion.findUnsavedWork(checkout)
  if (reasons.length > 0) {
    throw new Error(
      repoWorkspaceWorkRefusal('project', [`${checkout.repo}: ${reasons.join(', ')}`])
    )
  }
  const members = checkouts.map(({ repo, path, branch, base }) => ({ repo, path, branch, base }))
  const owner = projectGroupHookOwner(group)
  const archiveHookOverride = owner
    ? await gateFolderWorkspaceRemovalOnArchiveHook({
        repo: owner,
        worktreeId: folderWorkspaceKey(workspace.id),
        displayName: workspace.name,
        workspacePath: workspace.folderPath,
        cwd: workspace.folderPath,
        extraEnv: repoWorkspaceHookEnv(workspace.folderPath, members, { removed: checkout.repo }),
        runArchive: options.runHooks === true,
        allowFailure: options.allowFailedArchiveHook === true,
        runtimeTarget: () => undefined
      })
    : undefined
  // Checked again after the archive script ran: it may have left work, and nothing is changed yet.
  const latest = options.force ? [] : await deletion.findUnsavedWork(checkout)
  if (latest.length > 0) {
    throw new Error(repoWorkspaceWorkRefusal('project', [`${checkout.repo}: ${latest.join(', ')}`]))
  }
  await deletion.unlinkDirectoryLinksIn(checkout.path)
  await worktrees.removeManagedWorktree(`id:${checkout.worktreeId}`, {
    deleteBranch: true,
    force: options.force === true,
    waitForBackgroundRemoval: true
  })
  if (options.force && workspace.repoWorkspace) {
    await deletion.discardWorkspaceBranch(checkout, workspace.repoWorkspace.branch)
  }
  deps.notifyReposChanged()
  const { worktreeId: _id, repoId: _repoId, repoPath: _path, ...member } = checkout
  return archiveHookOverride ? { member, archiveHookOverride } : { member }
}
