import { describe, expect, it } from 'vitest'
import type { PendingFolderCreation } from '@/lib/workspace/creation/pending-folder-creation'
import {
  selectPendingWorktreeCreationKeys,
  toPendingCreationRefs
} from './pending-worktree-creation-keys'

const KEY = `c1 repo-api${String.fromCharCode(0)}group-1`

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
  it('shows the pending row while the workspace is not listed', () => {
    const pending = { c1: folderEntry({ folderWorkspaceId: 'fw-1' }) }
    expect(selectPendingWorktreeCreationKeys({}, 'visible', pending, [])).toEqual([KEY])
  })

  it('hides the pending row once its workspace is in the folder catalog', () => {
    const pending = { c1: folderEntry({ folderWorkspaceId: 'fw-1' }) }
    const catalog = [{ id: 'fw-1' }]
    expect(selectPendingWorktreeCreationKeys({}, 'visible', pending, catalog)).toEqual([])
    expect(selectPendingWorktreeCreationKeys({}, 'hidden', pending, catalog)).toEqual([KEY])
  })

  it('keeps the row while the listed workspace belongs to another creation', () => {
    const pending = { c1: folderEntry({ folderWorkspaceId: 'fw-1' }) }
    expect(selectPendingWorktreeCreationKeys({}, 'visible', pending, [{ id: 'fw-other' }])).toEqual(
      [KEY]
    )
  })

  it('returns the same array while neither slice changed', () => {
    const pending = { c1: folderEntry() }
    const catalog = [{ id: 'fw-1' }]
    expect(selectPendingWorktreeCreationKeys({}, 'visible', pending, catalog)).toBe(
      selectPendingWorktreeCreationKeys({}, 'visible', pending, catalog)
    )
  })

  it('parses a folder key into a ref placed under its project group', () => {
    expect(toPendingCreationRefs([KEY, 'c2 repo-web'])).toEqual([
      { creationId: 'c1', repoId: 'repo-api', projectGroupId: 'group-1' },
      { creationId: 'c2', repoId: 'repo-web' }
    ])
  })
})
