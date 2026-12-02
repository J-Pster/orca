import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { FolderWorkspaceCreateResult } from '../../../../../shared/folder-workspaces/folder-workspace-create'
import type { RepoWorkspaceCreationRequest } from './pending-folder-creation'
import type { FolderWorkspaceTailContext } from './folder-creation-execute'

const execute = vi.hoisted(() => ({ finishFolderWorkspaceCreate: vi.fn() }))
vi.mock('@/lib/workspace/creation/folder-creation-execute', () => execute)
const toastMock = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn() }))
vi.mock('sonner', () => ({ toast: toastMock }))

const flow = await import('./folder-creation-flow')

function request(
  overrides: Partial<RepoWorkspaceCreationRequest> = {}
): RepoWorkspaceCreationRequest {
  return {
    kind: 'repo-workspace',
    projectGroupId: 'group-1',
    repoIds: ['repo-api', 'repo-web'],
    name: 'checkout-flow',
    agent: null,
    quickPrompt: '',
    runtimeEnvironmentId: null,
    run: async () => undefined,
    ...overrides
  }
}

const tail: FolderWorkspaceTailContext = {
  projectGroup: {
    id: 'group-1',
    name: 'Platform',
    parentPath: '/repo/platform',
    parentGroupId: null,
    createdFrom: 'folder-scan',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1
  },
  quickAgent: null,
  startupPlan: null,
  startup: undefined,
  plan: null,
  hostStartsTerminal: false,
  agentArgs: undefined,
  launchDraftPrompt: null,
  runtimeEnvironmentId: null,
  isCancelled: () => true
}

const result: FolderWorkspaceCreateResult = {
  folderWorkspace: {
    id: 'fw-1',
    projectGroupId: 'group-1',
    name: 'checkout-flow',
    folderPath: '/repo/platform/checkout-flow',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1
  }
}

function pending() {
  return Object.values(useAppStore.getState().pendingFolderCreations)
}

describe('background multi-repo creation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    for (const entry of pending()) {
      useAppStore.getState().removePendingFolderCreation(entry.creationId)
    }
  })

  it('registers a visible pending row without taking over the main area', () => {
    const run = vi.fn(() => new Promise<void>(() => {}))
    const creationId = flow.runBackgroundRepoWorkspaceCreation(request({ run }))
    const entry = useAppStore.getState().pendingFolderCreations[creationId]
    expect(entry).toMatchObject({ status: 'creating', phase: 'preparing', loaderVisible: true })
    expect(useAppStore.getState().activePendingCreationId).not.toBe(creationId)
    expect(run).toHaveBeenCalledExactlyOnceWith(creationId)
  })

  it('makes a native-chat create its own active surface', () => {
    const creationId = flow.runBackgroundRepoWorkspaceCreation(
      request({
        agent: 'codex',
        agentLaunchRoute: 'structured-native-chat',
        run: () => new Promise<void>(() => {})
      })
    )
    expect(useAppStore.getState().activePendingCreationId).toBe(creationId)
    expect(useAppStore.getState().activeView).toBe('terminal')
  })

  it('turns a failed attempt into an error the row can retry or dismiss', async () => {
    const run = vi.fn().mockRejectedValueOnce(new Error('disk full'))
    const creationId = flow.runBackgroundRepoWorkspaceCreation(request({ run }))
    await vi.waitFor(() =>
      expect(useAppStore.getState().pendingFolderCreations[creationId].status).toBe('error')
    )
    expect(useAppStore.getState().pendingFolderCreations[creationId].error).toContain('disk full')
    expect(toastMock.error).toHaveBeenCalledTimes(1)

    run.mockImplementation(() => new Promise<void>(() => {}))
    flow.retryBackgroundRepoWorkspaceCreation(creationId)
    const retried = useAppStore.getState().pendingFolderCreations[creationId]
    expect(retried).toMatchObject({ status: 'creating', phase: 'preparing', error: undefined })
    expect(useAppStore.getState().activePendingCreationId).toBe(creationId)
    expect(run).toHaveBeenCalledTimes(2)

    flow.dismissBackgroundRepoWorkspaceCreation(creationId)
    expect(pending()).toEqual([])
  })

  it('ignores a failure that arrives after the row was dismissed', async () => {
    const failure = Promise.withResolvers<void>()
    const creationId = flow.runBackgroundRepoWorkspaceCreation(
      request({ run: () => failure.promise })
    )
    flow.dismissBackgroundRepoWorkspaceCreation(creationId)
    failure.reject(new Error('late'))
    await Promise.resolve()
    await Promise.resolve()
    expect(toastMock.error).not.toHaveBeenCalled()
  })

  it('creates with the pending id and finishes into the held chat input', async () => {
    const createFolderWorkspace = vi.fn(async () => result)
    const creationId = flow.runBackgroundRepoWorkspaceCreation(
      request({ run: () => new Promise<void>(() => {}) })
    )
    await flow.executeRepoWorkspaceCreation({
      creationId,
      input: { projectGroupId: 'group-1', name: 'checkout-flow', repoIds: ['repo-api'] },
      createFolderWorkspace,
      tail
    })
    expect(createFolderWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ creationId, repoIds: ['repo-api'] })
    )
    expect(execute.finishFolderWorkspaceCreate).toHaveBeenCalledTimes(1)
    const [context, finished, options] = execute.finishFolderWorkspaceCreate.mock.calls[0]
    expect(finished).toBe(result)
    expect(context.isCancelled()).toBe(false)
    expect(options.pending.creationId).toBe(creationId)
    options.onDone()
    expect(pending()).toEqual([])
  })

  it('does not reveal a workspace whose pending row was dismissed while main worked', async () => {
    const created = Promise.withResolvers<FolderWorkspaceCreateResult | null>()
    const creationId = flow.runBackgroundRepoWorkspaceCreation(
      request({ run: () => new Promise<void>(() => {}) })
    )
    const attempt = flow.executeRepoWorkspaceCreation({
      creationId,
      input: { projectGroupId: 'group-1', name: 'checkout-flow', repoIds: ['repo-api'] },
      createFolderWorkspace: () => created.promise,
      tail
    })
    flow.dismissBackgroundRepoWorkspaceCreation(creationId)
    created.resolve(result)
    await attempt
    expect(execute.finishFolderWorkspaceCreate).not.toHaveBeenCalled()
  })

  it('fails loudly when the create call yields nothing', async () => {
    const creationId = flow.runBackgroundRepoWorkspaceCreation(
      request({ run: () => new Promise<void>(() => {}) })
    )
    await expect(
      flow.executeRepoWorkspaceCreation({
        creationId,
        input: { projectGroupId: 'group-1', name: 'x', repoIds: ['repo-api'] },
        createFolderWorkspace: async () => null,
        tail
      })
    ).rejects.toThrow('could not be created')
  })

  describe('after the workspace exists', () => {
    afterEach(() => {
      useAppStore.setState({ folderWorkspaces: [] })
    })

    it('settles a failure after main reported the record instead of offering a second create', async () => {
      const run = vi.fn().mockRejectedValueOnce(new Error('merge failed'))
      const creationId = flow.runBackgroundRepoWorkspaceCreation(request({ run }))
      useAppStore.getState().updatePendingFolderCreation(creationId, {
        phase: 'running-setup',
        folderWorkspaceId: 'fw-1',
        heldChatMessage: 'fix the login bug'
      })
      await vi.waitFor(() => expect(pending()).toEqual([]))
      expect(toastMock.error).not.toHaveBeenCalled()
      expect(toastMock.warning).toHaveBeenCalledWith(expect.stringContaining('merge failed'))
      expect(toastMock.warning).toHaveBeenCalledWith(expect.any(String), {
        description: 'fix the login bug',
        duration: Infinity
      })
      expect(run).toHaveBeenCalledTimes(1)
    })

    it('does not re-create on Retry when the failed remote create did produce the workspace', async () => {
      const run = vi.fn().mockRejectedValueOnce(new Error('timeout'))
      const creationId = flow.runBackgroundRepoWorkspaceCreation(request({ run }))
      await vi.waitFor(() =>
        expect(useAppStore.getState().pendingFolderCreations[creationId].status).toBe('error')
      )
      const { startedAt } = useAppStore.getState().pendingFolderCreations[creationId]
      useAppStore.setState({
        folderWorkspaces: [{ ...result.folderWorkspace, createdAt: startedAt }]
      })
      flow.retryBackgroundRepoWorkspaceCreation(creationId)
      expect(pending()).toEqual([])
      expect(run).toHaveBeenCalledTimes(1)
    })

    it('treats a tail step that throws as a warning, not a creation error', async () => {
      execute.finishFolderWorkspaceCreate.mockImplementationOnce(() => {
        throw new Error('trust review failed')
      })
      const creationId = flow.runBackgroundRepoWorkspaceCreation(
        request({ run: () => new Promise<void>(() => {}) })
      )
      await flow.executeRepoWorkspaceCreation({
        creationId,
        input: { projectGroupId: 'group-1', name: 'checkout-flow', repoIds: ['repo-api'] },
        createFolderWorkspace: async () => result,
        tail
      })
      expect(pending()).toEqual([])
      expect(toastMock.warning).toHaveBeenCalledWith(expect.stringContaining('trust review failed'))
    })
  })
})
