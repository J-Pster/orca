import { lstat, readdir, rm, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { RepoWorkspaceMember } from '../../../shared/project/groups/project-group-repo-workspaces'
import type { Repo } from '../../../shared/repository/repo-types'
import { getFolderSourceRepos } from '../../../shared/folder-workspaces/folder-workspace-source-repos'
import { isPathInsideOrEqual } from '../../../shared/file-access/cross-platform-path'
import { composeWorktreeId } from '../../../shared/worktree/id'
import { DEFAULT_BASE_REF_PROBES } from '../../../shared/git/refs/git-default-base-ref'
import { repoWorkspaceWorkRefusal } from '../../../shared/project/groups/repo-workspace-removal-refusal'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { getLocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import type { RuntimeStore } from '../construction/runtime-store-contract'

export type RepoWorkspaceCheckout = RepoWorkspaceMember & {
  worktreeId: string
  repoId: string
  repoPath: string
}

/** The group's worktrees that live inside the workspace folder: the ones the workspace owns. */
export async function listRepoWorkspaceCheckouts(
  store: RuntimeStore,
  workspace: FolderWorkspace
): Promise<RepoWorkspaceCheckout[]> {
  const group = store.getProjectGroups?.().find((entry) => entry.id === workspace.projectGroupId)
  const repos: Repo[] = group
    ? getFolderSourceRepos(store.getRepos(), store.getProjectGroups?.() ?? [], group)
    : []
  const checkouts: RepoWorkspaceCheckout[] = []
  for (const repo of repos) {
    const worktrees = await readWorktreeList(
      repo.path,
      getLocalProjectWorktreeGitOptions(store, repo)
    )
    for (const worktree of worktrees) {
      if (worktree.isMainWorktree || !isPathInsideOrEqual(workspace.folderPath, worktree.path)) {
        continue
      }
      // Deleted by hand: nothing on disk to lose, and its branch stays; git prunes the record.
      if (!(await pathExists(worktree.path))) {
        continue
      }
      const branch = worktree.branch.replace(/^refs\/heads\//, '')
      checkouts.push({
        worktreeId: composeWorktreeId(repo.id, worktree.path),
        repoId: repo.id,
        repo: repo.displayName,
        repoPath: repo.path,
        path: worktree.path,
        branch,
        base: branch ? await readRecordedBase(worktree.path, branch) : ''
      })
    }
  }
  return checkouts
}

async function readRecordedBase(worktreePath: string, branch: string): Promise<string> {
  try {
    const { stdout } = await gitExecFileAsync(['config', '--get', `branch.${branch}.base`], {
      cwd: worktreePath
    })
    // Orca records local bases as full refs; hooks and messages get the short name a creation reports.
    return stdout.trim().replace(/^refs\/heads\//, '')
  } catch {
    return ''
  }
}

async function git(cwd: string, args: string[]): Promise<string> {
  return (await gitExecFileAsync(args, { cwd })).stdout
}

/** Why a checkout would lose work if removed now; empty when it is safe. */
export async function findUnsavedWork(checkout: RepoWorkspaceCheckout): Promise<string[]> {
  const reasons: string[] = []
  const status = await git(checkout.path, ['status', '--porcelain', '--untracked-files=all'])
  const changed = status.split('\n').filter((line) => line.trim().length > 0).length
  if (changed > 0) {
    reasons.push(`${changed} uncommitted or untracked file${changed === 1 ? '' : 's'}`)
  }
  if (!checkout.branch) {
    reasons.push('detached HEAD')
    return reasons
  }
  // A worktree Orca did not create has no recorded base; its project's default branch stands in.
  const bases = checkout.base ? [checkout.base] : await readDefaultBases(checkout.path)
  if (bases.length === 0) {
    reasons.push(`no base branch for ${checkout.branch}`)
    return reasons
  }
  const ahead = Number.parseInt(
    (await git(checkout.path, ['rev-list', '--count', checkout.branch, '--not', ...bases])).trim(),
    10
  )
  if (ahead > 0) {
    reasons.push(`${ahead} commit${ahead === 1 ? '' : 's'} not in ${bases.join(' or ')}`)
  }
  return reasons
}

/** Every default branch the checkout knows (local and origin): work merged into any of them is safe. */
async function readDefaultBases(cwd: string): Promise<string[]> {
  const stdout = await git(cwd, [
    'for-each-ref',
    '--format=%(refname)',
    ...DEFAULT_BASE_REF_PROBES.map(({ ref }) => ref)
  ])
  const present = new Set(stdout.split('\n').map((line) => line.trim()))
  return DEFAULT_BASE_REF_PROBES.filter(({ ref }) => present.has(ref)).map(
    ({ returnAs }) => returnAs
  )
}

/**
 * After a forced removal: the workspace branch still holds the discarded commits, and the safe
 * branch delete keeps a branch it cannot prove merged. The user chose to discard them, so it goes.
 * Only the workspace's own branch: a checkout switched to another branch keeps that branch.
 */
export async function discardWorkspaceBranch(
  checkout: RepoWorkspaceCheckout,
  workspaceBranch: string
): Promise<void> {
  if (!checkout.branch || checkout.branch !== workspaceBranch) {
    return
  }
  const exists = await git(checkout.repoPath, [
    'for-each-ref',
    '--format=%(refname)',
    `refs/heads/${checkout.branch}`
  ])
  if (exists.trim()) {
    await git(checkout.repoPath, ['branch', '-D', checkout.branch])
  }
}

async function pathExists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false
  )
}

/**
 * Folders that hold a git checkout no listed project owns (its project left the group): the
 * folder delete would take their work with it.
 */
async function findUnlistedCheckouts(
  folderPath: string,
  checkouts: readonly RepoWorkspaceCheckout[]
): Promise<string[]> {
  const entries = await readdir(folderPath, { withFileTypes: true }).catch(() => [])
  const unlisted: string[] = []
  for (const entry of entries) {
    const path = join(folderPath, entry.name)
    const listed = checkouts.some((checkout) => isPathInsideOrEqual(checkout.path, path))
    if (entry.isDirectory() && !listed && (await pathExists(join(path, '.git')))) {
      unlisted.push(entry.name)
    }
  }
  return unlisted
}

/** Read-only, over every checkout before anything changes; throws one line per checkout at risk. */
export async function assertRepoWorkspaceRemovable(
  folderPath: string,
  checkouts: readonly RepoWorkspaceCheckout[]
): Promise<void> {
  const findings: string[] = (await findUnlistedCheckouts(folderPath, checkouts)).map(
    (name) => `${name}: a git checkout of a project no longer in this group`
  )
  for (const checkout of checkouts) {
    const reasons = await findUnsavedWork(checkout).catch((error: unknown) => [
      `could not be checked (${error instanceof Error ? error.message : String(error)})`
    ])
    if (reasons.length > 0) {
      findings.push(`${checkout.repo}: ${reasons.join(', ')}`)
    }
  }
  if (findings.length > 0) {
    throw new Error(repoWorkspaceWorkRefusal('workspace', findings))
  }
}

/**
 * Deletes the workspace folder without following links: each link inside is unlinked first. What
 * remains is what the checkouts did not hold (setup files, notes): it goes to the recycle bin when
 * the host has one, so a file the user kept there can be restored.
 */
export async function removeRepoWorkspaceFolder(
  folderPath: string,
  trashFolder?: (path: string) => Promise<boolean>
): Promise<void> {
  const entries = await readdir(folderPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  })
  if (!entries) {
    return
  }
  for (const entry of entries) {
    await unlinkLinksUnder(join(folderPath, entry))
  }
  const deleteFolder = (): Promise<void> => rm(folderPath, { recursive: true, force: true })
  await removeFolderWhenReleased(folderPath, async () => {
    if (!(trashFolder && (await trashFolder(folderPath)))) {
      await deleteFolder()
    }
  }).catch(async (error: unknown) => {
    // A folder the recycle bin refuses (a network share, a drive without one) is deleted as a
    // headless host deletes it; any other failure stays loud.
    if (!trashFolder || !(await pathExists(folderPath))) {
      throw error
    }
    await removeFolderWhenReleased(folderPath, deleteFolder)
  })
}

const BUSY_FOLDER_CODES = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY'])
const BUSY_FOLDER_RETRY_DELAYS_MS = [100, 200, 300, 400, 500, 750, 1000, 1500]

/**
 * Windows keeps a folder busy for a moment after the terminals inside it are stopped, while their
 * processes exit. Retry those errors for about 5 s, then fail loud with the last one.
 */
async function removeFolderWhenReleased(
  folderPath: string,
  remove: () => Promise<void>
): Promise<void> {
  for (const delay of [...BUSY_FOLDER_RETRY_DELAYS_MS, null]) {
    try {
      await remove()
      return
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String(error.code) : ''
      // The recycle bin reports a busy folder without a code; only a gone folder ends its retries.
      const busy = BUSY_FOLDER_CODES.has(code) || (code === '' && (await pathExists(folderPath)))
      if (delay === null || !busy) {
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}

/**
 * Drops every directory link inside a checkout (a setup hook may link node_modules to the main
 * checkout) so removing the worktree can never delete through one. File links stay: deleting
 * one never follows it.
 */
export async function unlinkDirectoryLinksIn(root: string): Promise<void> {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    if (entry.isSymbolicLink()) {
      await rmdir(path).catch(() => undefined)
    } else if (entry.isDirectory() && entry.name !== '.git') {
      await unlinkDirectoryLinksIn(path)
    }
  }
}

async function unlinkLinksUnder(path: string): Promise<void> {
  const stats = await lstat(path)
  if (stats.isSymbolicLink()) {
    // Windows reports junctions as links too; rmdir drops a directory link, unlink a file link.
    await rmdir(path).catch(() => unlink(path))
    return
  }
  if (stats.isDirectory()) {
    for (const entry of await readdir(path)) {
      await unlinkLinksUnder(join(path, entry))
    }
  }
}
