import type { Repo } from '../../../../shared/repository/repo-types'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import type { WorktreeLineageResolution } from '../lineage/runtime-worktree-lineage-resolution'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { repoWorkspaceMemberPath } from '../../../project-groups/repo-workspace-layout'
import { readCheckedOutBranchRef } from '../../../git/worktrees/catalog/worktree-list-reader'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'

/** The local branch checked out in the project's main checkout: a multi-repo workspace branches from it. */
async function readProjectCheckedOutBranch(repo: Repo, store: RuntimeStore): Promise<string> {
  const ref = await readCheckedOutBranchRef(
    repo.path,
    getLocalProjectWorktreeGitOptions(store, repo)
  )
  if (!ref?.startsWith('refs/heads/')) {
    throw new Error(
      `${repo.displayName} has no branch checked out (detached HEAD). Check out a branch in ${repo.path} first.`
    )
  }
  return ref.slice('refs/heads/'.length)
}

/**
 * A worktree whose parent is a multi-repo workspace lands in that workspace's folder, on its branch,
 * branched from the project's checked-out local branch unless the caller named a base.
 */
export async function placeInRepoWorkspace(
  args: RuntimeManagedWorktreeCreateArgs,
  repo: Repo,
  lineage: WorktreeLineageResolution,
  store: RuntimeStore
): Promise<{
  args: RuntimeManagedWorktreeCreateArgs
  runGroupSetup?: () => Promise<string | undefined>
}> {
  if (lineage.kind !== 'lineage' || lineage.parent.type !== 'folder') {
    return { args }
  }
  const folder = lineage.parent.folderWorkspace
  if (!folder.repoWorkspace) {
    return { args }
  }
  const shouldRunGroupSetup = args.setupDecision !== 'skip'
  const placedArgs: RuntimeManagedWorktreeCreateArgs = {
    ...args,
    // A multi-repo workspace runs its group setup hook instead of the individual project's setup.
    ...(shouldRunGroupSetup ? { setupDecision: 'skip' as const } : {}),
    name: repo.displayName,
    nameWasGenerated: undefined,
    worktreePath: repoWorkspaceMemberPath(folder.folderPath, repo.path),
    branchNameOverride: folder.repoWorkspace.branch,
    branchIntent: 'create-exact',
    baseBranch: args.baseBranch ?? (await readProjectCheckedOutBranch(repo, store))
  }
  if (!shouldRunGroupSetup) {
    return { args: placedArgs }
  }
  return {
    args: placedArgs,
    runGroupSetup: async () => {
      const group = store.getProjectGroups?.().find((entry) => entry.id === folder.projectGroupId)
      if (!group) {
        return undefined
      }
      const { runRepoWorkspaceSetup } = await import('../../repositories/repo-workspace-setup')
      return runRepoWorkspaceSetup(store, group, folder, repo.displayName)
    }
  }
}
