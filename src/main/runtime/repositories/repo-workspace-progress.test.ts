import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FolderWorkspaceCreateProgress } from '../../../shared/folder-workspaces/folder-workspace-create'
import type { RuntimeProjectGroupDependencies } from './runtime-project-group-contract'
import type { ProjectGroup } from '../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../construction/test-context/runtime-store-partial-fixture'

const calls: { log: string[]; memberTotal: number } = vi.hoisted(() => ({
  log: [],
  memberTotal: 2
}))

vi.mock('./repo-workspace-creation', () => ({
  planRepoWorkspace: vi.fn(() => ({
    folderPath: '/ws/g-ws-a',
    branch: 'ws/a',
    repos: [{ id: 'repo-api' }, { id: 'repo-web' }]
  })),
  createRepoWorkspaceFolder: vi.fn(async () => {
    calls.log.push('folder-created')
  }),
  removeEmptyRepoWorkspaceFolder: vi.fn(async () => undefined),
  // Mirrors the real helper's contract: onMember runs before each project's worktree.
  createRepoWorkspaceMembers: vi.fn(
    async (
      _deps: unknown,
      _workspace: unknown,
      repos: readonly Repo[],
      onMember?: (done: number, total: number) => void
    ) => {
      repos.forEach((_repo, index) => {
        onMember?.(index, repos.length)
        calls.log.push(`worktree-${index}`)
      })
      return []
    }
  ),
  createRepoWorkspaceMember: vi.fn(),
  planRepoWorkspaceAddition: vi.fn()
}))
vi.mock('../../plugins/hooks/workspace-create-plugin-hook', () => ({
  createFolderWorkspaceWithPluginHooks: vi.fn(
    async (
      input: { creationId?: string; onProgress?: unknown },
      create: (request: unknown) => unknown
    ) => {
      calls.log.push(`record-created creationId=${String(input.creationId)}`)
      expect('onProgress' in input).toBe(false)
      return create(input)
    }
  )
}))

const { createRepoWorkspace } = await import('./repo-workspace-operations')

const group: ProjectGroup = {
  id: 'group-1',
  name: 'g',
  parentPath: '/repos',
  parentGroupId: null,
  createdFrom: 'folder-scan',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 1,
  updatedAt: 1
}
const workspace = storeFolderWorkspace({
  id: 'fw-1',
  projectGroupId: 'group-1',
  folderPath: '/ws/g-ws-a'
})

function createDeps(finish: RuntimeProjectGroupDependencies['finishFolderCreation']) {
  const deps: RuntimeProjectGroupDependencies = {
    getStore: () => null,
    resolveRepo: vi.fn(),
    notifyReposChanged: vi.fn(),
    resolveFolderConnectionId: () => null,
    teardownFolderWorkspacePtys: vi.fn(async () => undefined),
    acquireFileWatcherRemoval: vi.fn(async () => ({ finish: async () => undefined })),
    cleanupRemovedFolderWorkspaceState: vi.fn(),
    emitWorktreeLifecycle: vi.fn(),
    managedWorktrees: { createManagedWorktree: vi.fn(), removeManagedWorktree: vi.fn() },
    finishFolderCreation: finish
  }
  return deps
}

function createStore() {
  return partialRuntimeStore({
    createFolderWorkspace: vi.fn(() => workspace),
    removeFolderWorkspace: vi.fn()
  })
}

describe('createRepoWorkspace progress', () => {
  beforeEach(() => {
    calls.log = []
  })

  it('reports the folder, each project, then setup, in that order', async () => {
    const events: FolderWorkspaceCreateProgress[] = []
    const deps = createDeps(async () => {
      calls.log.push('finish')
      return { folderWorkspace: workspace }
    })
    await createRepoWorkspace(
      deps,
      {
        projectGroupId: 'group-1',
        name: 'a',
        repoIds: ['repo-api', 'repo-web'],
        creationId: 'creation-1',
        onProgress: (progress) => {
          events.push(progress)
          calls.log.push(`progress:${progress.phase}`)
        }
      },
      group,
      createStore()
    )
    expect(events).toEqual([
      { phase: 'creating-folder' },
      { phase: 'creating-worktrees', done: 0, total: 2 },
      { phase: 'creating-worktrees', done: 1, total: 2 },
      { phase: 'running-setup', folderWorkspaceId: 'fw-1' }
    ])
    expect(calls.log).toEqual([
      'progress:creating-folder',
      'folder-created',
      'record-created creationId=undefined',
      'progress:creating-worktrees',
      'worktree-0',
      'progress:creating-worktrees',
      'worktree-1',
      'progress:running-setup',
      'finish'
    ])
  })

  it('works without a listener', async () => {
    const deps = createDeps(async () => ({ folderWorkspace: workspace }))
    await expect(
      createRepoWorkspace(
        deps,
        { projectGroupId: 'group-1', name: 'a', repoIds: ['repo-api'] },
        group,
        createStore()
      )
    ).resolves.toEqual({ folderWorkspace: workspace })
  })
})
