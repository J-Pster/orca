import { describe, expect, it } from 'vitest'
import type { FolderWorkspaceCreateProgressEvent } from '../../../../../shared/folder-workspaces/folder-workspace-create'
import { folderCreationProgressPatch } from './folder-creation-progress'
import { selectPendingCreationView } from './pending-creation-view'
import {
  folderCreationHeldMessage,
  folderCreationProgressLabel,
  type PendingFolderCreation,
  type RepoWorkspaceCreationRequest
} from './pending-folder-creation'
import { deriveFolderSetupSteps } from '@/components/worktree-creation/folder-setup-steps'

const request: RepoWorkspaceCreationRequest = {
  kind: 'repo-workspace',
  projectGroupId: 'group-1',
  repoIds: ['repo-api'],
  name: 'checkout-flow',
  agent: 'codex',
  agentLaunchRoute: 'structured-native-chat',
  quickPrompt: 'build it',
  promptDelivery: 'auto-submit',
  runtimeEnvironmentId: null,
  run: async () => undefined
}

function entry(overrides: Partial<PendingFolderCreation> = {}): PendingFolderCreation {
  return {
    creationId: 'c1',
    status: 'creating',
    phase: 'preparing',
    startedAt: 0,
    indeterminate: false,
    loaderVisible: true,
    request,
    ...overrides
  }
}

describe('folder creation progress', () => {
  it('maps each main phase event to a patch that clears the previous counter', () => {
    const events: FolderWorkspaceCreateProgressEvent[] = [
      { creationId: 'c1', phase: 'creating-folder' },
      { creationId: 'c1', phase: 'creating-worktrees', done: 1, total: 3 },
      { creationId: 'c1', phase: 'running-setup', folderWorkspaceId: 'fw-1' }
    ]
    expect(events.map(folderCreationProgressPatch)).toEqual([
      { phase: 'creating-folder', progress: undefined },
      { phase: 'creating-worktrees', progress: { done: 1, total: 3 } },
      { phase: 'running-setup', progress: undefined, folderWorkspaceId: 'fw-1' }
    ])
  })

  it('labels the worktree phase with the project being created', () => {
    expect(
      folderCreationProgressLabel(
        entry({ phase: 'creating-worktrees', progress: { done: 1, total: 3 } })
      )
    ).toBe('Creating worktrees 2/3…')
    expect(folderCreationProgressLabel(entry({ indeterminate: true }))).toBe(
      'Setting up your workspace…'
    )
  })

  it('treats a submitted auto-submit prompt as the held first message until the user sends one', () => {
    expect(folderCreationHeldMessage(entry())).toBe('build it')
    expect(folderCreationHeldMessage(entry({ heldChatMessage: 'other' }))).toBe('other')
    expect(
      folderCreationHeldMessage({ request: { ...request, promptDelivery: 'draft' } })
    ).toBeNull()
  })
})

describe('pending creation view', () => {
  it('reads a folder entry as a chat surface that hands off to its workspace', () => {
    const state = {
      pendingWorktreeCreations: {},
      pendingFolderCreations: {
        c1: entry({ worktreeId: 'folder:fw-1', chatInputHandedOff: true })
      }
    }
    expect(selectPendingCreationView(state, 'c1')).toEqual({
      kind: 'folder',
      creationId: 'c1',
      status: 'creating',
      visible: true,
      opensNativeChat: true,
      handoffWorktreeId: 'folder:fw-1'
    })
    expect(selectPendingCreationView(state, 'missing')).toBeUndefined()
    expect(selectPendingCreationView(state, null)).toBeUndefined()
  })

  it('hides a folder entry whose loader is off until it fails', () => {
    const hidden = {
      pendingWorktreeCreations: {},
      pendingFolderCreations: { c1: entry({ loaderVisible: false }) }
    }
    expect(selectPendingCreationView(hidden, 'c1')?.visible).toBe(false)
    const failed = {
      pendingWorktreeCreations: {},
      pendingFolderCreations: { c1: entry({ loaderVisible: false, status: 'error' }) }
    }
    expect(selectPendingCreationView(failed, 'c1')?.visible).toBe(true)
  })
})

describe('deriveFolderSetupSteps', () => {
  it('runs the folder step before the first phase event', () => {
    const steps = deriveFolderSetupSteps(entry({ phaseLog: [{ phase: 'preparing', at: 0 }] }), 50)
    expect(steps.map((step) => [step.id, step.state])).toEqual([
      ['create-folder', 'running'],
      ['create-worktrees', 'pending'],
      ['setup', 'pending'],
      ['start-agent', 'pending']
    ])
  })

  it('counts the project being created and finishes the earlier steps', () => {
    const steps = deriveFolderSetupSteps(
      entry({
        phase: 'creating-worktrees',
        progress: { done: 1, total: 2 },
        phaseLog: [
          { phase: 'preparing', at: 0 },
          { phase: 'creating-folder', at: 10 },
          { phase: 'creating-worktrees', at: 30 }
        ]
      }),
      100
    )
    expect(steps[0]).toMatchObject({ id: 'create-folder', state: 'done', elapsedMs: 20 })
    expect(steps[1]).toMatchObject({
      id: 'create-worktrees',
      state: 'running',
      elapsedMs: 70,
      count: { current: 2, total: 2 }
    })
    expect(steps[2]).toMatchObject({ id: 'setup', state: 'pending' })
  })

  it('marks the running step failed on error until the chat has opened', () => {
    const steps = deriveFolderSetupSteps(
      entry({
        status: 'error',
        phase: 'running-setup',
        phaseLog: [
          { phase: 'creating-folder', at: 0 },
          { phase: 'creating-worktrees', at: 5 },
          { phase: 'running-setup', at: 9 }
        ]
      }),
      100
    )
    expect(steps.map((step) => step.state)).toEqual(['done', 'done', 'failed', 'pending'])
  })

  it('shows one indeterminate step for a remote runtime', () => {
    const steps = deriveFolderSetupSteps(entry({ indeterminate: true, startedAt: 10 }), 60)
    expect(steps.map((step) => [step.id, step.state, step.elapsedMs])).toEqual([
      ['setup', 'running', 50],
      ['start-agent', 'pending', null]
    ])
  })
})
