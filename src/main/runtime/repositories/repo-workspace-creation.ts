import { mkdir, rmdir } from 'node:fs/promises'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../shared/project/groups/project-group-types'
import type { RepoWorkspaceMember } from '../../../shared/project/groups/project-group-repo-workspaces'
import type { Repo } from '../../../shared/repository/repo-types'
import { getFolderSourceRepos } from '../../../shared/folder-workspaces/folder-workspace-source-repos'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { resolveRepoWorkspaceLayout } from '../../project-groups/repo-workspace-layout'
import { FolderWorkspaceCreateRefusedError } from '../../project-groups/folder-workspace-create-refusal'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import type { RepoWorkspaceWorktrees } from './runtime-project-group-contract'

export type PlannedRepoWorkspace = {
  folderPath: string
  branch: string
  repos: Repo[]
}

/** Refusals before anything exists on disk or in the store. */
export function planRepoWorkspace(
  store: RuntimeStore,
  group: ProjectGroup,
  input: { name?: string; folderPath?: string | null; repoIds: string[] }
): PlannedRepoWorkspace {
  const settings = group.repoWorkspaces
  if (!settings?.enabled || !group.parentPath) {
    throw new FolderWorkspaceCreateRefusedError(
      'Multi-repo workspaces are off for this group. Turn them on in the group settings.'
    )
  }
  if (group.connectionId) {
    throw new FolderWorkspaceCreateRefusedError(
      'Multi-repo workspaces work only for groups on this computer.'
    )
  }
  if (input.folderPath) {
    throw new FolderWorkspaceCreateRefusedError(
      'A multi-repo workspace gets its folder from the group template; do not pass a folder.'
    )
  }
  const name = input.name?.trim()
  if (!name) {
    throw new FolderWorkspaceCreateRefusedError('Name the workspace: its folder and branch use it.')
  }
  const groupRepos = getFolderSourceRepos(store.getRepos(), store.getProjectGroups?.() ?? [], group)
  const repos = [...new Set(input.repoIds)].map((id) => {
    const repo = groupRepos.find((entry) => entry.id === id)
    if (!repo) {
      throw new FolderWorkspaceCreateRefusedError(
        `Project ${id} is not a Git project of this group.`
      )
    }
    return repo
  })
  return { ...resolveRepoWorkspaceLayout({ parentPath: group.parentPath, settings, name }), repos }
}

/** The project to add to an existing multi-repo workspace; refuses one it already holds. */
export async function planRepoWorkspaceAddition(
  store: RuntimeStore,
  group: ProjectGroup,
  workspace: FolderWorkspace,
  repoId: string
): Promise<Repo> {
  const repo = getFolderSourceRepos(store.getRepos(), store.getProjectGroups?.() ?? [], group).find(
    (entry) => entry.id === repoId
  )
  if (!repo) {
    throw new Error(`Project ${repoId} is not a Git project of this group.`)
  }
  const { listRepoWorkspaceCheckouts } = await import('./repo-workspace-deletion')
  const checkouts = await listRepoWorkspaceCheckouts(store, workspace)
  if (checkouts.some((checkout) => checkout.repoPath === repo.path)) {
    throw new Error(`${repo.displayName} is already in this workspace.`)
  }
  return repo
}

/** Creates the folder itself; an existing folder is never adopted. */
export async function createRepoWorkspaceFolder(folderPath: string): Promise<void> {
  try {
    await mkdir(folderPath)
  } catch (error) {
    if (getErrorCode(error) === 'EEXIST') {
      throw new FolderWorkspaceCreateRefusedError(
        `${folderPath} already exists. Pick another workspace name.`
      )
    }
    throw error
  }
}

/** Adds one project's worktree to the workspace; placement puts it in the folder on the shared branch. */
export async function createRepoWorkspaceMember(
  deps: RepoWorkspaceWorktrees,
  workspace: FolderWorkspace,
  repo: Repo
): Promise<RepoWorkspaceMember & { worktreeId: string }> {
  const created = await deps.createManagedWorktree({
    repoSelector: `id:${repo.id}`,
    name: repo.displayName,
    lineage: { parentWorkspace: folderWorkspaceKey(workspace.id) },
    setupDecision: 'skip',
    activate: false,
    creatorProvenance: { kind: 'host' }
  })
  const { worktree } = created
  return {
    worktreeId: worktree.id,
    repo: repo.displayName,
    path: worktree.path,
    branch: worktree.branch.replace(/^refs\/heads\//, ''),
    base: worktree.baseRef ?? ''
  }
}

/** Creates every member, or none: a failure removes the worktrees, branches and folder made here. */
export async function createRepoWorkspaceMembers(
  deps: RepoWorkspaceWorktrees,
  workspace: FolderWorkspace,
  repos: readonly Repo[],
  /** Called before each project's worktree with the count already created and the total. */
  onMember?: (done: number, total: number) => void
): Promise<RepoWorkspaceMember[]> {
  const created: (RepoWorkspaceMember & { worktreeId: string })[] = []
  for (const repo of repos) {
    onMember?.(created.length, repos.length)
    try {
      created.push(await createRepoWorkspaceMember(deps, workspace, repo))
    } catch (error) {
      const leftovers = await rollBackRepoWorkspaceMembers(deps, created)
      const reason = error instanceof Error ? error.message : String(error)
      const cleanup =
        leftovers.length > 0
          ? `These could not be removed, check them by hand: ${leftovers.join(', ')}.`
          : 'Nothing was kept.'
      throw new Error(`Could not create the worktree for ${repo.displayName}: ${reason} ${cleanup}`)
    }
  }
  return created.map(({ worktreeId: _id, ...member }) => member)
}

async function rollBackRepoWorkspaceMembers(
  deps: RepoWorkspaceWorktrees,
  created: readonly (RepoWorkspaceMember & { worktreeId: string })[]
): Promise<string[]> {
  const leftovers: string[] = []
  for (const member of created.toReversed()) {
    try {
      await deps.removeManagedWorktree(`id:${member.worktreeId}`, {
        deleteBranch: true,
        waitForBackgroundRemoval: true
      })
    } catch (error) {
      console.warn(`[repo-workspace] rollback could not remove ${member.path}:`, error)
      leftovers.push(member.path)
    }
  }
  return leftovers
}

/** Removes the folder only when empty, so a rollback never deletes anything it did not create. */
export async function removeEmptyRepoWorkspaceFolder(folderPath: string): Promise<void> {
  await rmdir(folderPath).catch((error: NodeJS.ErrnoException) => {
    console.warn(`[repo-workspace] kept ${folderPath}: ${error.code ?? error.message}`)
  })
}
