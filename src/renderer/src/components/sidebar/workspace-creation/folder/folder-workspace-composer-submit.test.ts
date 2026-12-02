import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FolderWorkspaceCreateResult } from '../../../../../../shared/folder-workspaces/folder-workspace-create'
import type { RepoWorkspaceCreationRequest } from '@/lib/workspace/creation/pending-folder-creation'
import { makeFolderWorkspace, makeProjectGroup } from './folder-workspace-composer-submit-fixtures'
import type { SubmitFolderWorkspaceCreateParams } from './folder-workspace-composer-submit-input'

const flow = vi.hoisted(() => ({
  runBackgroundRepoWorkspaceCreation: vi.fn(),
  executeRepoWorkspaceCreation: vi.fn(async (_args: unknown) => undefined)
}))
const execute = vi.hoisted(() => ({ finishFolderWorkspaceCreate: vi.fn() }))
vi.mock('@/lib/workspace/creation/folder-creation-flow', () => flow)
vi.mock('@/lib/workspace/creation/folder-creation-execute', () => execute)

const { submitFolderWorkspaceCreate } = await import('./folder-workspace-composer-submit')

function params(
  overrides: Partial<SubmitFolderWorkspaceCreateParams> = {}
): SubmitFolderWorkspaceCreateParams {
  return {
    projectGroup: makeProjectGroup(),
    name: 'checkout-flow',
    lastAutoName: '',
    linkedWorkItem: null,
    note: '',
    quickAgent: null,
    autoRenameBranchFromWork: undefined,
    agentCmdOverrides: undefined,
    createFolderWorkspace: vi.fn(),
    onOpenChange: vi.fn(),
    ...overrides
  }
}

describe('submitFolderWorkspaceCreate routing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('sends a multi-repo create to the background and closes the composer at once', async () => {
    const createFolderWorkspace = vi.fn()
    const onOpenChange = vi.fn()
    const submitted = await submitFolderWorkspaceCreate(
      params({ repoIds: ['repo-api', 'repo-web'], createFolderWorkspace, onOpenChange })
    )
    expect(submitted).toBe(true)
    expect(createFolderWorkspace).not.toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false)
    expect(flow.runBackgroundRepoWorkspaceCreation).toHaveBeenCalledTimes(1)
    const request: RepoWorkspaceCreationRequest =
      flow.runBackgroundRepoWorkspaceCreation.mock.calls[0][0]
    expect(request).toMatchObject({
      kind: 'repo-workspace',
      projectGroupId: 'group-1',
      repoIds: ['repo-api', 'repo-web'],
      runtimeEnvironmentId: null
    })
    expect(execute.finishFolderWorkspaceCreate).not.toHaveBeenCalled()
  })

  it('runs the background attempt with the same create input and the pending id', async () => {
    const createFolderWorkspace = vi.fn()
    await submitFolderWorkspaceCreate(params({ repoIds: ['repo-api'], createFolderWorkspace }))
    const request: RepoWorkspaceCreationRequest =
      flow.runBackgroundRepoWorkspaceCreation.mock.calls[0][0]
    await request.run('creation-1')
    expect(flow.executeRepoWorkspaceCreation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        creationId: 'creation-1',
        createFolderWorkspace,
        input: expect.objectContaining({ projectGroupId: 'group-1', repoIds: ['repo-api'] })
      })
    )
  })

  it('still awaits a plain folder create and closes the composer only after it', async () => {
    const created = Promise.withResolvers<FolderWorkspaceCreateResult | null>()
    const createFolderWorkspace = vi.fn(() => created.promise)
    const onOpenChange = vi.fn()
    const submitted = submitFolderWorkspaceCreate(params({ createFolderWorkspace, onOpenChange }))
    await Promise.resolve()
    expect(createFolderWorkspace).toHaveBeenCalledTimes(1)
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(flow.runBackgroundRepoWorkspaceCreation).not.toHaveBeenCalled()

    const result: FolderWorkspaceCreateResult = { folderWorkspace: makeFolderWorkspace() }
    created.resolve(result)
    await expect(submitted).resolves.toBe(true)
    expect(execute.finishFolderWorkspaceCreate).toHaveBeenCalledTimes(1)
    const [, finished, options] = execute.finishFolderWorkspaceCreate.mock.calls[0]
    expect(finished).toBe(result)
    options.beforeActivate()
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('reports a plain create that produced nothing as not submitted', async () => {
    const createFolderWorkspace = vi.fn(async () => null)
    await expect(submitFolderWorkspaceCreate(params({ createFolderWorkspace }))).resolves.toBe(
      false
    )
    expect(execute.finishFolderWorkspaceCreate).not.toHaveBeenCalled()
  })
})
