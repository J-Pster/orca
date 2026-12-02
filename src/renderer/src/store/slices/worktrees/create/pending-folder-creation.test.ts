import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import type {
  PendingFolderCreation,
  RepoWorkspaceCreationRequest
} from '@/lib/workspace/creation/pending-folder-creation'
import { pendingCreationChatDraftScopeKey } from '@/lib/workspace/creation/pending-worktree-creation'

const draftRemoval = vi.hoisted(() => ({ deleteNativeChatComposerDraft: vi.fn() }))
vi.mock('@/components/native-chat/drafts/native-chat-composer-draft-removal', () => draftRemoval)

function entry(overrides: Partial<PendingFolderCreation> = {}): PendingFolderCreation {
  const request: RepoWorkspaceCreationRequest = {
    kind: 'repo-workspace',
    projectGroupId: 'group-1',
    repoIds: ['repo-api', 'repo-web'],
    name: 'checkout-flow',
    agent: null,
    quickPrompt: '',
    runtimeEnvironmentId: null,
    run: async () => undefined
  }
  return {
    creationId: 'c1',
    status: 'creating',
    phase: 'preparing',
    startedAt: 100,
    indeterminate: false,
    loaderVisible: true,
    request,
    ...overrides
  }
}

describe('pending folder creation slice', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('begins an entry with its first phase logged and activates it only on request', () => {
    const store = createTestStore()
    store.getState().beginPendingFolderCreation(entry(), { activate: false })
    expect(store.getState().pendingFolderCreations.c1.phaseLog).toEqual([
      { phase: 'preparing', at: 100 }
    ])
    expect(store.getState().activePendingCreationId).toBeNull()

    store.getState().beginPendingFolderCreation(entry({ creationId: 'c2' }), { activate: true })
    expect(store.getState().activePendingCreationId).toBe('c2')
  })

  it('appends each phase change to the log and keeps the progress counter', () => {
    const store = createTestStore()
    store.getState().beginPendingFolderCreation(entry(), { activate: false })
    store.getState().updatePendingFolderCreation('c1', { phase: 'creating-folder' })
    store.getState().updatePendingFolderCreation('c1', {
      phase: 'creating-worktrees',
      progress: { done: 1, total: 2 }
    })
    const current = store.getState().pendingFolderCreations.c1
    expect(current.phaseLog?.map((record) => record.phase)).toEqual([
      'preparing',
      'creating-folder',
      'creating-worktrees'
    ])
    expect(current.progress).toEqual({ done: 1, total: 2 })
  })

  it('writes nothing for a patch that changes nothing', () => {
    const store = createTestStore()
    store.getState().beginPendingFolderCreation(entry(), { activate: false })
    const patch = { phase: 'creating-worktrees', progress: { done: 0, total: 2 } } as const
    store.getState().updatePendingFolderCreation('c1', patch)
    const before = store.getState().pendingFolderCreations
    store.getState().updatePendingFolderCreation('c1', {
      phase: 'creating-worktrees',
      progress: { done: 0, total: 2 }
    })
    expect(store.getState().pendingFolderCreations).toBe(before)
  })

  it('starts a fresh phase log when a retry sets a new startedAt', () => {
    const store = createTestStore()
    store.getState().beginPendingFolderCreation(entry(), { activate: false })
    store.getState().updatePendingFolderCreation('c1', { phase: 'running-setup', status: 'error' })
    store.getState().updatePendingFolderCreation('c1', {
      status: 'creating',
      phase: 'preparing',
      startedAt: 500
    })
    expect(store.getState().pendingFolderCreations.c1.phaseLog).toEqual([
      { phase: 'preparing', at: 500 }
    ])
  })

  it('ignores an update for an entry that was removed', () => {
    const store = createTestStore()
    store.getState().updatePendingFolderCreation('missing', { phase: 'running-setup' })
    expect(store.getState().pendingFolderCreations).toEqual({})
  })

  it('removes the entry, its active pointer and its chat draft', () => {
    const store = createTestStore()
    store.getState().beginPendingFolderCreation(entry(), { activate: true })
    store.getState().removePendingFolderCreation('c1')
    expect(store.getState().pendingFolderCreations).toEqual({})
    expect(store.getState().activePendingCreationId).toBeNull()
    expect(draftRemoval.deleteNativeChatComposerDraft).toHaveBeenCalledWith(
      pendingCreationChatDraftScopeKey('c1')
    )
  })

  it('keeps another creation active when a background one is removed', () => {
    const store = createTestStore()
    store.getState().beginPendingFolderCreation(entry({ creationId: 'c1' }), { activate: false })
    store.getState().beginPendingFolderCreation(entry({ creationId: 'c2' }), { activate: true })
    store.getState().removePendingFolderCreation('c1')
    expect(store.getState().activePendingCreationId).toBe('c2')
  })

  it('lets the shared active pointer select a folder creation', () => {
    const store = createTestStore()
    store.getState().beginPendingFolderCreation(entry(), { activate: false })
    store.getState().setActivePendingWorktreeCreation('c1')
    expect(store.getState().activePendingCreationId).toBe('c1')
    store.getState().setActivePendingWorktreeCreation('unknown')
    expect(store.getState().activePendingCreationId).toBe('c1')
  })
})
