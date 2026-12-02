import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FolderWorkspaceCreateResult } from '../../../../../shared/folder-workspaces/folder-workspace-create'
import type { AgentSessionLaunchPlan } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import type { FolderWorkspaceTailContext } from './folder-creation-execute'

const mocks = vi.hoisted(() => ({
  begin: vi.fn(),
  reveal: vi.fn(() => ({ primaryTabId: 'tab-1' })),
  release: vi.fn(),
  warning: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { warning: mocks.warning, error: vi.fn() } }))
vi.mock('@/store/slices/worktrees/create/created-worktree-setup-trust', () => ({
  reviewSetupTrustMismatch: vi.fn()
}))
vi.mock('@/lib/agent-session/structured-agent-session-provisional-tab', () => ({
  beginStructuredAgentSessionProvisionalLaunch: mocks.begin
}))
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealFolderWorkspace: mocks.reveal
}))
vi.mock('@/lib/agent-session/launch/routing/agent-session-launch-plan', () => ({
  adoptAgentSessionLaunchVerdict: (verdict: unknown) => verdict
}))
vi.mock('@/components/native-chat/drafts/native-chat-draft-attachment-staging', () => ({
  captureNativeChatStagedInput: () => ({ release: mocks.release, prepare: vi.fn() }),
  hasNativeChatStagedFiles: () => false
}))

const { finishFolderWorkspaceCreate } = await import('./folder-creation-execute')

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

function context(): FolderWorkspaceTailContext {
  const plan: AgentSessionLaunchPlan = {
    route: 'structured-native-chat',
    requestId: 'request-1',
    agent: 'codex',
    begin: () => null,
    launch: async () => null
  }
  return {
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
    quickAgent: 'codex',
    startupPlan: null,
    startup: undefined,
    plan,
    hostStartsTerminal: false,
    agentArgs: undefined,
    launchDraftPrompt: null,
    runtimeEnvironmentId: null,
    isCancelled: () => false
  }
}

describe('finishFolderWorkspaceCreate when the chat launch declines', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.begin.mockReturnValue(undefined)
  })

  it('reveals the workspace, releases the staged input and hands the held message back', () => {
    const onDone = vi.fn()
    finishFolderWorkspaceCreate(context(), result, {
      pending: {
        creationId: 'c1',
        held: { message: 'fix the login bug', attachments: [], skills: undefined }
      },
      onDone
    })
    expect(mocks.reveal).toHaveBeenCalledTimes(1)
    expect(mocks.release).toHaveBeenCalledTimes(1)
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(mocks.warning).toHaveBeenCalledWith(expect.any(String), {
      description: 'fix the login bug',
      duration: Infinity
    })
  })

  it('stays quiet when nothing was held', () => {
    finishFolderWorkspaceCreate(context(), result, {
      pending: { creationId: 'c1', held: null }
    })
    expect(mocks.reveal).toHaveBeenCalledTimes(1)
    expect(mocks.warning).not.toHaveBeenCalled()
  })
})
