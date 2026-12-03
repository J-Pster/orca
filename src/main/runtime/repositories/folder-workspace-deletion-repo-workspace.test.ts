import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeProjectGroupDependencies } from './runtime-project-group-contract'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { RepoWorkspaceCheckout } from './repo-workspace-deletion'

const deletion = vi.hoisted(() => ({
  listRepoWorkspaceCheckouts: vi.fn(),
  assertRepoWorkspaceRemovable: vi.fn(),
  unlinkDirectoryLinksIn: vi.fn(async () => undefined),
  discardWorkspaceBranch: vi.fn(async () => undefined),
  removeRepoWorkspaceFolder: vi.fn(async () => undefined)
}))

vi.mock('./repo-workspace-deletion', () => deletion)

const { deleteFolderWorkspaceRow } = await import('./folder-workspace-deletion')

const api: RepoWorkspaceCheckout = {
  worktreeId: 'repo-api::/ws/g-ws-a/api',
  repoId: 'repo-api',
  repo: 'api',
  repoPath: '/repos/api',
  path: '/ws/g-ws-a/api',
  branch: 'ws/a',
  base: 'main'
}

function createDeps() {
  const removeManagedWorktree = vi.fn(async () => undefined)
  const removeFolderWorkspace = vi.fn(() => true)
  const rawStore = {
    getFolderWorkspaces: () => [
      {
        id: 'fw-1',
        projectGroupId: 'group-1',
        name: 'a',
        folderPath: '/ws/g-ws-a',
        repoWorkspace: { branch: 'ws/a' }
      }
    ],
    getProjectGroups: () => [],
    getBots: () => [],
    getWorkspaceSessionHostIds: () => [],
    removeFolderWorkspace
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal test double implementing only the RuntimeStore methods read by deleteFolderWorkspaceRow.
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
  return { deps, removeManagedWorktree, removeFolderWorkspace }
}

beforeEach(() => {
  vi.clearAllMocks()
  deletion.listRepoWorkspaceCheckouts.mockResolvedValue([api])
  deletion.assertRepoWorkspaceRemovable.mockResolvedValue(undefined)
})

describe('deleting a multi-repo workspace', () => {
  it('refuses when work appeared after the first check, before removing any checkout', async () => {
    deletion.assertRepoWorkspaceRemovable
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Nothing was deleted: api: 1 untracked file.'))
    const { deps, removeManagedWorktree, removeFolderWorkspace } = createDeps()

    await expect(deleteFolderWorkspaceRow(deps, 'fw-1', {})).rejects.toThrow('1 untracked file')
    expect(removeManagedWorktree).not.toHaveBeenCalled()
    expect(deletion.removeRepoWorkspaceFolder).not.toHaveBeenCalled()
    expect(removeFolderWorkspace).not.toHaveBeenCalled()
  })

  it('with force, skips both checks and discards only the workspace branch', async () => {
    const { deps, removeManagedWorktree, removeFolderWorkspace } = createDeps()

    await deleteFolderWorkspaceRow(deps, 'fw-1', { force: true })

    expect(deletion.assertRepoWorkspaceRemovable).not.toHaveBeenCalled()
    expect(removeManagedWorktree).toHaveBeenCalledWith(`id:${api.worktreeId}`, {
      deleteBranch: true,
      force: true,
      waitForBackgroundRemoval: true
    })
    expect(deletion.discardWorkspaceBranch).toHaveBeenCalledWith(api, 'ws/a')
    expect(deletion.removeRepoWorkspaceFolder).toHaveBeenCalledWith(
      '/ws/g-ws-a',
      expect.any(Function)
    )
    expect(removeFolderWorkspace).toHaveBeenCalledWith('fw-1')
  })
})
