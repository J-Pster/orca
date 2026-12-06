import { describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { storeFolderWorkspace } from '../construction/test-context/runtime-store-partial-fixture'
import { createRepoWorkspaceMembers } from './repo-workspace-creation'

function repo(id: string): Repo {
  return { id, path: `/repos/${id}`, displayName: id, badgeColor: '#000', addedAt: 1 }
}

const workspace = storeFolderWorkspace({
  id: 'fw-1',
  projectGroupId: 'group-1',
  folderPath: '/ws/g-ws-a'
})

describe('createRepoWorkspaceMembers progress', () => {
  it('reports the count already created before each project, then no more', async () => {
    const createManagedWorktree = vi.fn()
    createManagedWorktree.mockImplementation(async (args: { repoSelector: string }) => ({
      worktree: {
        id: `wt-${args.repoSelector}`,
        path: `/ws/g-ws-a/${args.repoSelector}`,
        branch: 'refs/heads/ws/a',
        baseRef: 'main'
      }
    }))
    const seen: [number, number][] = []
    const members = await createRepoWorkspaceMembers(
      { createManagedWorktree, removeManagedWorktree: vi.fn() },
      workspace,
      [repo('api'), repo('web'), repo('docs')],
      (done, total) => seen.push([done, total])
    )
    expect(seen).toEqual([
      [0, 3],
      [1, 3],
      [2, 3]
    ])
    expect(members.map((member) => member.repo)).toEqual(['api', 'web', 'docs'])
    expect(createManagedWorktree.mock.calls.map(([args]) => args.name)).toEqual([
      'api',
      'web',
      'docs'
    ])
  })

  it('stops reporting at the project that failed and rolls the others back', async () => {
    const createManagedWorktree = vi.fn()
    createManagedWorktree
      .mockResolvedValueOnce({
        worktree: { id: 'wt-1', path: '/ws/api', branch: 'refs/heads/ws/a', baseRef: 'main' }
      })
      .mockRejectedValueOnce(new Error('disk full'))
    const removeManagedWorktree = vi.fn(async () => undefined)
    const seen: [number, number][] = []
    await expect(
      createRepoWorkspaceMembers(
        { createManagedWorktree, removeManagedWorktree },
        workspace,
        [repo('api'), repo('web'), repo('docs')],
        (done, total) => seen.push([done, total])
      )
    ).rejects.toThrow('Could not create the worktree for web: disk full')
    expect(seen).toEqual([
      [0, 3],
      [1, 3]
    ])
    expect(removeManagedWorktree).toHaveBeenCalledTimes(1)
  })
})
