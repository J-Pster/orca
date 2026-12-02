import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'

vi.mock('@/lib/workspace/ownership/folder-workspace-runtime-owner', () => ({
  findFolderWorkspaceOwner: () => ({ id: 'ws-1', projectGroupId: 'g1' }),
  getExecutionHostIdForFolderWorkspace: () => 'local'
}))
vi.mock('./folder-workspace-routing', () => ({
  folderWorkspaceOwnerTarget: () => ({ kind: 'local' })
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), warning: vi.fn() } }))

const initial = useAppStore.getState()

afterEach(() => {
  useAppStore.setState(initial, true)
})

function trackDeleteState(): string[] {
  const calls: string[] = []
  const mark = initial.markWorktreesDeleting
  const clear = initial.clearWorktreeDeleteState
  useAppStore.setState({
    markWorktreesDeleting: (targets) => {
      calls.push(
        `mark:${targets.map((target) => (typeof target === 'string' ? target : target.id)).join(',')}`
      )
      mark(targets)
    },
    clearWorktreeDeleteState: (id, hostId) => {
      calls.push(`clear:${id}`)
      clear(id, hostId)
    }
  })
  return calls
}

describe('folder workspace deletion feedback', () => {
  it('marks the row deleting before removal and clears it afterwards', async () => {
    const calls = trackDeleteState()
    const deleted = await useAppStore.getState().deleteFolderWorkspace('ws-1', {
      remove: async () => {
        calls.push('remove')
        return true
      }
    })
    expect(deleted).toBe(true)
    expect(calls).toEqual(['mark:folder:ws-1', 'remove', 'clear:folder:ws-1'])
  })

  it('clears the deleting state when removal fails', async () => {
    const calls = trackDeleteState()
    const deleted = await useAppStore.getState().deleteFolderWorkspace('ws-1', {
      remove: async () => {
        calls.push('remove')
        throw new Error('refused')
      }
    })
    expect(deleted).toBe(false)
    expect(calls).toEqual(['mark:folder:ws-1', 'remove', 'clear:folder:ws-1'])
    expect(useAppStore.getState().deleteStateByWorktreeId['folder:ws-1']).toBeUndefined()
  })
})
