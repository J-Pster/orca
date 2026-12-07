import fs from 'node:fs/promises'
import path from 'node:path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../../shared/file-access/cross-platform-path'
import type { RepoWorkspaceMember } from '../../../../shared/project/groups/project-group-repo-workspaces'
import { repoWorkspaceWorkRefusal } from '../../../../shared/project/groups/repo-workspace-removal-refusal'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { composeWorktreeId, splitWorktreeId } from '../../../../shared/worktree/id'
import { readWorktreeList } from '../../../git/worktrees/catalog/worktree-list-reader'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  discardWorkspaceBranch,
  findUnsavedWork,
  unlinkDirectoryLinksIn,
  type RepoWorkspaceCheckout
} from '../../repositories/repo-workspace-deletion'
import {
  copyWorktreeIncludedFiles,
  readWorktreeIncludeFromOrcaYaml
} from './task-folder-include-copy'
import {
  assertSafeGitArg,
  resolveTaskFolderMemberBaseRef,
  runTaskFolderGit,
  taskFolderBranchExists
} from './task-folder-git'
import { resolvePlainFolderMemberRelativePath } from './plain-folder-task-folder'

function findTaskFolderBranch(
  taskFolderRoot: string,
  members: readonly TaskFolderMemberCheckout[]
): string {
  const existing = members.find((m) => m.kind === 'git' && m.branch?.trim())?.branch?.trim()
  if (existing) {
    return assertSafeGitArg(existing, 'branch')
  }
  const fallback = path
    .basename(taskFolderRoot)
    .trim()
    .replaceAll(/\s+/g, '-')
    .replaceAll(/[^a-zA-Z0-9._/-]+/g, '-')
  return assertSafeGitArg(fallback || 'workspace', 'branch')
}

async function syncTaskFolderJson(
  taskFolderRoot: string,
  members: readonly TaskFolderMemberCheckout[]
): Promise<void> {
  const jsonPath = path.join(taskFolderRoot, '.orca-task-folder.json')
  try {
    const raw = await fs.readFile(jsonPath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return
    }
    const next = {
      ...parsed,
      members: [...members],
      updatedAt: Date.now()
    }
    await fs.writeFile(jsonPath, JSON.stringify(next, null, 2), 'utf8')
  } catch {
    // Missing or unreadable manifest is non-fatal; metadata in store stays authoritative.
  }
}

export async function addRepoToTaskFolderWorkspace(
  store: RuntimeStore,
  worktreeId: string,
  repoId: string
): Promise<{ member: RepoWorkspaceMember }> {
  const meta = store.getWorktreeMeta(worktreeId)
  if (!meta?.taskFolderRoot) {
    throw new Error('Projects can be added or removed only in a multi-repo workspace.')
  }
  const taskFolderRoot = meta.taskFolderRoot
  const repo = store.getRepos().find((entry) => entry.id === repoId)
  if (!repo || isFolderRepo(repo)) {
    throw new Error(`Project ${repoId} is not a Git project on this host.`)
  }
  if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
    throw new Error(`Project ${repo.displayName} is not a local repository.`)
  }
  const liveWorktrees = await readWorktreeList(
    repo.path,
    getLocalProjectWorktreeGitOptions(store, repo)
  )
  if (
    liveWorktrees.some((wt) => !wt.isMainWorktree && isPathInsideOrEqual(taskFolderRoot, wt.path))
  ) {
    throw new Error(`${repo.displayName} is already in this workspace.`)
  }

  const parsedAnchor = splitWorktreeId(worktreeId)
  const anchorRepo = parsedAnchor ? store.getRepo(parsedAnchor.repoId) : undefined
  const setup = anchorRepo
    ? store.getProjectHostSetups?.().find((entry) => entry.repoId === anchorRepo.id)
    : undefined
  const project = setup
    ? store.getProjects?.().find((entry) => entry.id === setup.projectId)
    : undefined
  const projectMember = project?.members?.find(
    (entry) =>
      entry.repoId === repo.id ||
      (entry.sourcePath &&
        normalizeRuntimePathForComparison(entry.sourcePath) ===
          normalizeRuntimePathForComparison(repo.path))
  )

  const existingMembers = meta.taskFolderMembers ?? []
  const branchName = findTaskFolderBranch(taskFolderRoot, existingMembers)
  const usedPaths = new Set(existingMembers.map((entry) => entry.relativePath))
  const segment =
    repo.displayName
      .trim()
      .replaceAll(/[\\/]+/g, '-')
      .replaceAll(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^\.+/, '')
      .replace(/^-+|-+$/g, '') || path.basename(repo.path)
  const relativePath = anchorRepo
    ? resolvePlainFolderMemberRelativePath(
        anchorRepo.path,
        {
          memberId: projectMember?.id ?? `member_${repo.id}`,
          displayName: repo.displayName,
          kind: 'git',
          sourcePath: repo.path,
          repoId: repo.id,
          segment
        },
        usedPaths
      )
    : segment
  const checkoutPath = path.join(taskFolderRoot, ...relativePath.split('/'))
  await fs.mkdir(path.dirname(checkoutPath), { recursive: true })

  const existingBranch = await taskFolderBranchExists(repo.path, branchName)
  const resolvedBase = existingBranch
    ? undefined
    : await resolveTaskFolderMemberBaseRef({
        repoPath: repo.path,
        memberDefaultBase: projectMember?.defaultBaseBranch ?? repo.worktreeBaseRef,
        memberDefaultRemote: projectMember?.defaultRemote
      })
  const addArgs = existingBranch
    ? ['worktree', 'add', '--end-of-options', checkoutPath, branchName]
    : resolvedBase
      ? ['worktree', 'add', '-b', branchName, '--end-of-options', checkoutPath, resolvedBase]
      : ['worktree', 'add', '-b', branchName, '--end-of-options', checkoutPath]
  await runTaskFolderGit(repo.path, addArgs)

  const includePaths = await readWorktreeIncludeFromOrcaYaml(repo.path)
  await copyWorktreeIncludedFiles(repo.path, checkoutPath, includePaths)

  const rawGitDir = (
    await runTaskFolderGit(checkoutPath, ['rev-parse', '--git-dir']).catch(() => '')
  ).trim()
  const gitdirPath = rawGitDir ? path.resolve(checkoutPath, rawGitDir) : undefined
  const markerStat = await fs.lstat(path.join(checkoutPath, '.git')).catch(() => null)
  const gitMarkerInode = markerStat ? `${markerStat.dev}:${markerStat.ino}` : undefined

  const nextCheckout: TaskFolderMemberCheckout = {
    memberId: projectMember?.id ?? `member_${repo.id}`,
    displayName: repo.displayName,
    kind: 'git',
    sourcePath: repo.path,
    checkoutPath,
    relativePath,
    repoId: repo.id,
    branch: branchName,
    ...(gitdirPath ? { gitdirPath } : {}),
    ...(gitMarkerInode ? { gitMarkerInode, gitMarkerIdentityOrigin: 'creation' as const } : {}),
    branchCreatedByOrca: !existingBranch
  }
  const nextMembers = [...existingMembers, nextCheckout]
  store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId: LOCAL_EXECUTION_HOST_ID }), {
    taskFolderMembers: nextMembers
  })
  await syncTaskFolderJson(taskFolderRoot, nextMembers)

  return {
    member: {
      repo: repo.displayName,
      path: checkoutPath,
      branch: branchName,
      base: resolvedBase ?? ''
    }
  }
}

export async function removeRepoFromTaskFolderWorkspace(
  store: RuntimeStore,
  worktreeId: string,
  repoId: string,
  options: { force?: boolean } = {}
): Promise<{ member: RepoWorkspaceMember }> {
  const meta = store.getWorktreeMeta(worktreeId)
  if (!meta?.taskFolderRoot) {
    throw new Error('Projects can be added or removed only in a multi-repo workspace.')
  }
  const taskFolderRoot = meta.taskFolderRoot
  const repo = store.getRepos().find((entry) => entry.id === repoId)
  if (!repo || isFolderRepo(repo)) {
    throw new Error(`Project ${repoId} is not a Git project on this host.`)
  }
  const liveWorktrees = await readWorktreeList(
    repo.path,
    getLocalProjectWorktreeGitOptions(store, repo)
  )
  const liveCheckout = liveWorktrees.find(
    (wt) => !wt.isMainWorktree && isPathInsideOrEqual(taskFolderRoot, wt.path)
  )
  if (!liveCheckout) {
    throw new Error('That project has no worktree in this workspace. Nothing was removed.')
  }
  const branch = liveCheckout.branch.replace(/^refs\/heads\//, '')
  const checkout: RepoWorkspaceCheckout = {
    worktreeId: composeWorktreeId(repo.id, liveCheckout.path),
    repoId: repo.id,
    repo: repo.displayName,
    repoPath: repo.path,
    path: liveCheckout.path,
    branch,
    base: ''
  }
  if (!options.force) {
    const reasons = await findUnsavedWork(checkout)
    if (reasons.length > 0) {
      throw new Error(
        repoWorkspaceWorkRefusal('project', [`${checkout.repo}: ${reasons.join(', ')}`])
      )
    }
  }

  await unlinkDirectoryLinksIn(checkout.path).catch(() => undefined)
  await runTaskFolderGit(
    repo.path,
    options.force
      ? ['worktree', 'remove', '--force', '--', checkout.path]
      : ['worktree', 'remove', '--', checkout.path]
  )

  const existingMembers = meta.taskFolderMembers ?? []
  const normalizedCheckout = normalizeRuntimePathForComparison(checkout.path)
  const matchingMember = existingMembers.find(
    (entry) =>
      normalizeRuntimePathForComparison(entry.checkoutPath) === normalizedCheckout ||
      entry.repoId === repo.id
  )
  if (branch) {
    if (options.force) {
      await discardWorkspaceBranch(checkout, branch).catch(() => undefined)
    } else if (matchingMember?.branchCreatedByOrca) {
      await runTaskFolderGit(repo.path, ['branch', '-d', '--', branch]).catch(() => undefined)
    }
  }

  const nextMembers = existingMembers.filter(
    (entry) =>
      normalizeRuntimePathForComparison(entry.checkoutPath) !== normalizedCheckout &&
      entry.repoId !== repo.id
  )
  store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId: LOCAL_EXECUTION_HOST_ID }), {
    taskFolderMembers: nextMembers
  })
  await syncTaskFolderJson(taskFolderRoot, nextMembers)

  return {
    member: {
      repo: checkout.repo,
      path: checkout.path,
      branch: checkout.branch,
      base: checkout.base
    }
  }
}
