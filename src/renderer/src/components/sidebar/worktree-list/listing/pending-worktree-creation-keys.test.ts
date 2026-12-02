import { describe, expect, it } from 'vitest'
import type { PendingFolderCreation } from '@/lib/workspace/creation/pending-folder-creation'
import { selectPendingWorktreeCreationKeys } from './pending-worktree-creation-keys'

function folderEntry(overrides: Partial<PendingFolderCreation> = {}): PendingFolderCreation {
  return {
    creationId: 'c1',
    status: 'creating',
    phase: 'running-setup',
    startedAt: 0,
    indeterminate: false,
    loaderVisible: true,
    request: {
      kind: 'repo-workspace',
      projectGroupId: 'group-1',
      repoIds: ['repo-api', 'repo-web'],
      name: 'checkout-flow',
      agent: null,
      quickPrompt: '',
      runtimeEnvironmentId: null,
      run: async () => undefined
    },
    ...overrides
  }
}

describe('pending folder creation keys', () => {
  it('shows the pending row under the first project while the workspace is not listed', () => {
    const pending = { c1: folderEntry({ folderWorkspaceId: 'fw-1' }) }
    expect(selectPendingWorktreeCreationKeys({}, 'visible', pending, [])).toEqual(['c1 repo-api'])
  })

  it('hides the pending row once its workspace is in the folder catalog', () => {
    const pending = { c1: folderEntry({ folderWorkspaceId: 'fw-1' }) }
    const catalog = [{ id: 'fw-1' }]
    expect(selectPendingWorktreeCreationKeys({}, 'visible', pending, catalog)).toEqual([])
    expect(selectPendingWorktreeCreationKeys({}, 'hidden', pending, catalog)).toEqual([
      'c1 repo-api'
    ])
  })

  it('keeps the row while the listed workspace belongs to another creation', () => {
    const pending = { c1: folderEntry({ folderWorkspaceId: 'fw-1' }) }
    expect(selectPendingWorktreeCreationKeys({}, 'visible', pending, [{ id: 'fw-other' }])).toEqual(
      ['c1 repo-api']
    )
  })

  it('returns the same array while neither slice changed', () => {
    const pending = { c1: folderEntry() }
    const catalog = [{ id: 'fw-1' }]
    expect(selectPendingWorktreeCreationKeys({}, 'visible', pending, catalog)).toBe(
      selectPendingWorktreeCreationKeys({}, 'visible', pending, catalog)
    )
  })
})
