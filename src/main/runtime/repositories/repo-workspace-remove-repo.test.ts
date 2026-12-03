import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeProjectGroupDependencies } from './runtime-project-group-contract'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { RepoWorkspaceCheckout } from './repo-workspace-deletion'

const deletion = vi.hoisted(() => ({
  listRepoWorkspaceCheckouts: vi.fn(),
  findUnsavedWork: vi.fn(),
  unlinkDirectoryLinksIn: vi.fn(async () => undefined),
  discardWorkspaceBranch: vi.fn(async () => undefined)
}))
const archiveGate = vi.hoisted(() => vi.fn(async () => undefined))

vi.mock('./repo-workspace-deletion', () => deletion)
vi.mock('../../workspaces/removal/folder-workspace-archive-hook', () => ({
  gateFolderWorkspaceRemovalOnArchiveHook: archiveGate
}))

const { removeRepoFromRepoWorkspace } = await import('./repo-workspace-operations')

const api: RepoWorkspaceCheckout = {
  worktreeId: 'repo-api::/ws/g-ws-a/api',
  repoId: 'repo-api',
  repo: 'api',
  repoPath: '/repos/api',
  path: '/ws/g-ws-a/api',
  branch: 'ws/a',
  base: 'main'
}
const web: RepoWorkspaceCheckout = {
  ...api,
  worktreeId: 'repo-web::/ws/g-ws-a/web',
  repoId: 'repo-web',
  repo: 'web',
  repoPath: '/repos/web',
  path: '/ws/g-ws-a/web'
}

function createDeps(repoWorkspace = true) {
  const removeManagedWorktree = vi.fn(async () => undefined)
  const rawStore = {
    getFolderWorkspaces: () => [
      {
        id: 'fw-1',
        projectGroupId: 'group-1',
        name: 'a',
        folderPath: '/ws/g-ws-a',
        ...(repoWorkspace ? { repoWorkspace: { branch: 'ws/a' } } : {})
      }
    ],
    getProjectGroups: () => [{ id: 'group-1', name: 'g', parentPath: '/repos' }]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal test double implementing only the RuntimeStore methods read by removeRepoFromRepoWorkspace.
  const store = rawStore as unknown as RuntimeStore
  const deps: RuntimeProjectGroupDependencies = {
    getStore: () => store,
    resolveRepo: vi.fn(),
    notifyReposChanged: vi.fn(),
    resolveFolderConnectionId: () => null,
    teardownFolderWorkspacePtys: vi.fn(async () => undefined),
    acquireFileWatcherRemoval: vi.fn(async () => ({ finish: async () => undefined })),
    cleanupRemovedFolderWorkspaceState: vi.fn(),
    emitWorktreeLifecycle: vi.fn(),
    managedWorktrees: { createManagedWorktree: vi.fn(), removeManagedWorktree }
  }
  return { deps, removeManagedWorktree }
}

beforeEach(() => {
  vi.clearAllMocks()
  deletion.listRepoWorkspaceCheckouts.mockResolvedValue([api, web])
  deletion.findUnsavedWork.mockResolvedValue([])
})

describe('removeRepoFromRepoWorkspace', () => {
  it('removes only the named project worktree and its branch', async () => {
    const { deps, removeManagedWorktree } = createDeps()
    const result = await removeRepoFromRepoWorkspace(deps, 'fw-1', 'repo-web', {})

    expect(result).toEqual({
      member: { repo: 'web', path: web.path, branch: 'ws/a', base: 'main' }
    })
    expect(deletion.unlinkDirectoryLinksIn).toHaveBeenCalledWith(web.path)
    expect(removeManagedWorktree).toHaveBeenCalledTimes(1)
    expect(removeManagedWorktree).toHaveBeenCalledWith(`id:${web.worktreeId}`, {
      deleteBranch: true,
      force: false,
      waitForBackgroundRemoval: true
    })
    expect(deletion.discardWorkspaceBranch).not.toHaveBeenCalled()
    expect(deps.notifyReposChanged).toHaveBeenCalled()
  })

  it('refuses, and removes nothing, while the checkout holds unsaved work', async () => {
    deletion.findUnsavedWork.mockResolvedValue(['uncommitted changes'])
    const { deps, removeManagedWorktree } = createDeps()

    await expect(removeRepoFromRepoWorkspace(deps, 'fw-1', 'repo-web', {})).rejects.toThrow(
      'Nothing was removed: this project holds work that is not in its base branch. Merge it first, or force the removal to discard it. web: uncommitted changes.'
    )
    expect(archiveGate).not.toHaveBeenCalled()
    expect(deletion.unlinkDirectoryLinksIn).not.toHaveBeenCalled()
    expect(removeManagedWorktree).not.toHaveBeenCalled()
  })

  it('with force, discards the unsaved work instead of refusing', async () => {
    deletion.findUnsavedWork.mockResolvedValue(['uncommitted changes'])
    const { deps, removeManagedWorktree } = createDeps()

    await removeRepoFromRepoWorkspace(deps, 'fw-1', 'repo-web', { force: true })

    expect(deletion.findUnsavedWork).not.toHaveBeenCalled()
    expect(removeManagedWorktree).toHaveBeenCalledWith(`id:${web.worktreeId}`, {
      deleteBranch: true,
      force: true,
      waitForBackgroundRemoval: true
    })
    expect(deletion.discardWorkspaceBranch).toHaveBeenCalledWith(web, 'ws/a')
  })

  it('refuses when the archive script left work, before unlinking or removing anything', async () => {
    deletion.findUnsavedWork.mockResolvedValueOnce([]).mockResolvedValueOnce(['1 untracked file'])
    const { deps, removeManagedWorktree } = createDeps()

    await expect(removeRepoFromRepoWorkspace(deps, 'fw-1', 'repo-web', {})).rejects.toThrow(
      'web: 1 untracked file.'
    )
    expect(deletion.unlinkDirectoryLinksIn).not.toHaveBeenCalled()
    expect(removeManagedWorktree).not.toHaveBeenCalled()
  })

  it('refuses a project with no worktree in the workspace', async () => {
    const { deps, removeManagedWorktree } = createDeps()

    await expect(removeRepoFromRepoWorkspace(deps, 'fw-1', 'repo-other', {})).rejects.toThrow(
      'That project has no worktree in this workspace. Nothing was removed.'
    )
    expect(removeManagedWorktree).not.toHaveBeenCalled()
  })

  it('refuses a plain folder workspace', async () => {
    const { deps } = createDeps(false)

    await expect(removeRepoFromRepoWorkspace(deps, 'fw-1', 'repo-web', {})).rejects.toThrow(
      'Projects can be added or removed only in a multi-repo workspace.'
    )
    expect(deletion.listRepoWorkspaceCheckouts).not.toHaveBeenCalled()
  })
})
