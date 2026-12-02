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
): Promise<RuntimeManagedWorktreeCreateArgs> {
  if (lineage.kind !== 'lineage' || lineage.parent.type !== 'folder') {
    return args
  }
  const folder = lineage.parent.folderWorkspace
  if (!folder.repoWorkspace) {
    return args
  }
  return {
    ...args,
    name: folder.name,
    nameWasGenerated: undefined,
    worktreePath: repoWorkspaceMemberPath(folder.folderPath, repo.path),
    branchNameOverride: folder.repoWorkspace.branch,
    branchIntent: 'create-exact',
    baseBranch: args.baseBranch ?? (await readProjectCheckedOutBranch(repo, store))
  }
}
