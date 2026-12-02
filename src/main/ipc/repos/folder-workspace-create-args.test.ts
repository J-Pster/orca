import { describe, expect, it } from 'vitest'
import { FolderWorkspaceCreateArgs } from './repo-ipc-arg-schemas'

describe('folder workspace create arguments', () => {
  it('keeps the creation id a renderer sends so main can tag progress events with it', () => {
    const parsed = FolderWorkspaceCreateArgs.parse({
      projectGroupId: 'group-1',
      name: 'checkout-flow',
      repoIds: ['repo-api', 'repo-web'],
      creationId: 'creation-1'
    })
    expect(parsed.creationId).toBe('creation-1')
    expect(parsed.repoIds).toEqual(['repo-api', 'repo-web'])
  })

  it('treats the creation id as optional', () => {
    const parsed = FolderWorkspaceCreateArgs.parse({ projectGroupId: 'group-1', name: 'plain' })
    expect(parsed.creationId).toBeUndefined()
  })

  it('refuses an empty creation id', () => {
    expect(() =>
      FolderWorkspaceCreateArgs.parse({ projectGroupId: 'group-1', creationId: '' })
    ).toThrow()
  })
})
