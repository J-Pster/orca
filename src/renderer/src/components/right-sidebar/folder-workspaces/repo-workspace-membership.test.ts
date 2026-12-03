import { beforeEach, describe, expect, it, vi } from 'vitest'
import { worktreeRemovalReplyTimeoutMs } from '../../../../../shared/worktree/removal/archive-hook-removal-gate'

const rpc = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))
const capability = vi.hoisted(() => ({ runtimeTargetSupportsCapability: vi.fn() }))

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({ projectGroups: [] }) } }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => rpc)
vi.mock('@/runtime/rpc/compatibility/runtime-target-capability', () => capability)

const { addRepoOnOwner, removeRepoOnOwner } = await import('./repo-workspace-membership')

const remote = { kind: 'environment', environmentId: 'env-linux' } as const
const ipc = {
  addRepo: vi.fn(async () => ({ member: { repo: 'api' } })),
  removeRepo: vi.fn(async () => ({ member: { repo: 'api' } }))
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('window', { api: { folderWorkspaces: ipc } })
  capability.runtimeTargetSupportsCapability.mockResolvedValue(true)
  rpc.callRuntimeRpc.mockResolvedValue({ member: { repo: 'api' } })
})

describe('repo workspace membership routing', () => {
  it('stays on local IPC for a workspace this computer owns', async () => {
    await addRepoOnOwner(
      { kind: 'local' },
      { folderWorkspaceId: 'fw', repoId: 'r', runSetup: true }
    )
    await removeRepoOnOwner(
      { kind: 'local' },
      { folderWorkspaceId: 'fw', repoId: 'r', runHooks: false }
    )
    expect(ipc.addRepo).toHaveBeenCalledTimes(1)
    expect(ipc.removeRepo).toHaveBeenCalledTimes(1)
    expect(rpc.callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('sends add and remove, force included, to the host that owns the workspace', async () => {
    await addRepoOnOwner(remote, { folderWorkspaceId: 'fw', repoId: 'r', runSetup: true })
    await removeRepoOnOwner(remote, {
      folderWorkspaceId: 'fw',
      repoId: 'r',
      runHooks: false,
      force: true
    })
    expect(ipc.addRepo).not.toHaveBeenCalled()
    expect(ipc.removeRepo).not.toHaveBeenCalled()
    expect(rpc.callRuntimeRpc).toHaveBeenNthCalledWith(
      1,
      remote,
      'folderWorkspace.addRepo',
      { folderWorkspaceId: 'fw', repoId: 'r', runSetup: true },
      // A checkout plus the group's setup: the worktree-removal budget with its hook.
      { timeoutMs: worktreeRemovalReplyTimeoutMs(true) }
    )
    expect(rpc.callRuntimeRpc).toHaveBeenNthCalledWith(
      2,
      remote,
      'folderWorkspace.removeRepo',
      { folderWorkspaceId: 'fw', repoId: 'r', runHooks: false, force: true },
      { timeoutMs: worktreeRemovalReplyTimeoutMs(false) }
    )
  })

  it('refuses, without calling the host, when the host predates multi-repo workspaces', async () => {
    capability.runtimeTargetSupportsCapability.mockResolvedValue(false)
    await expect(
      removeRepoOnOwner(remote, { folderWorkspaceId: 'fw', repoId: 'r', runHooks: false })
    ).rejects.toThrow('Update Orca on the computer that owns this workspace')
    expect(rpc.callRuntimeRpc).not.toHaveBeenCalled()
  })
})
