import type { CommandHandler } from '../dispatch/dispatch'
import type { RuntimeClient } from '../runtime/client'
import type { Repo } from '../../shared/repository/repo-types'
import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import type { RepoWorkspaceMember } from '../../shared/project/groups/project-group-repo-workspaces'
import type { ArchiveHookOverride } from '../../shared/worktree/removal/archive-hook-removal-gate'
import { worktreeRemovalReplyTimeoutMs } from '../../shared/worktree/removal/archive-hook-removal-gate'
import { folderIdOfSelector } from '../../shared/workspace/identity/workspace-scope'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { getRequiredWorktreeSelector } from '../workspace-selection/workspace-selector'

type Flags = Map<string, string | boolean>

/**
 * The multi-repo workspace a command targets: a folder workspace selector, or one of its
 * projects' worktrees (an agent working inside a checkout can pass --worktree current).
 */
async function resolveRepoWorkspaceId(
  client: RuntimeClient,
  flags: Flags,
  cwd: string
): Promise<string> {
  const selector = await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
  const folderId = folderIdOfSelector(selector)
  if (folderId !== undefined) {
    return folderId
  }
  const shown = await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
    worktree: selector
  })
  const parentKey = shown.result.worktree.workspaceLineage?.parentWorkspaceKey
  const parentFolderId = parentKey ? folderIdOfSelector(parentKey) : undefined
  if (parentFolderId === undefined) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--worktree must name a multi-repo workspace (folder:<id>) or a project worktree inside one.'
    )
  }
  return parentFolderId
}

async function resolveRepoId(client: RuntimeClient, flags: Flags): Promise<string> {
  const repo = getRequiredStringFlag(flags, 'repo')
  return (await client.call<{ repo: Repo }>('repo.show', { repo })).result.repo.id
}

function formatMember(verb: string, member: RepoWorkspaceMember): string {
  return `${verb}: ${member.repo}\npath: ${member.path}\nbranch: ${member.branch}`
}

export const WORKTREE_REPO_MEMBERSHIP_HANDLERS: Record<string, CommandHandler> = {
  'worktree add-repo': async ({ flags, client, cwd, json }) => {
    const folderWorkspaceId = await resolveRepoWorkspaceId(client, flags, cwd)
    const repoId = await resolveRepoId(client, flags)
    const runHooks = flags.get('run-hooks') === true
    const result = await client.call<{ member: RepoWorkspaceMember; warning?: string }>(
      'folderWorkspace.addRepo',
      { folderWorkspaceId, repoId, runSetup: runHooks },
      { timeoutMs: worktreeRemovalReplyTimeoutMs(runHooks) }
    )
    if (!json && result.result.warning) {
      console.error(`warning: ${result.result.warning}`)
    }
    printResult(result, json, (value) => formatMember('added', value.member))
  },
  'worktree remove-repo': async ({ flags, client, cwd, json }) => {
    const runHooks = flags.get('run-hooks') === true
    const allowFailedArchiveHook = flags.get('allow-failed-archive-hook') === true
    if (allowFailedArchiveHook && !runHooks) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--allow-failed-archive-hook requires --run-hooks.'
      )
    }
    const folderWorkspaceId = await resolveRepoWorkspaceId(client, flags, cwd)
    const repoId = await resolveRepoId(client, flags)
    const result = await client.call<{
      member: RepoWorkspaceMember
      archiveHookOverride?: ArchiveHookOverride
    }>(
      'folderWorkspace.removeRepo',
      {
        folderWorkspaceId,
        repoId,
        runHooks,
        allowFailedArchiveHook,
        ...(flags.get('force') === true ? { force: true } : {})
      },
      { timeoutMs: worktreeRemovalReplyTimeoutMs(runHooks) }
    )
    printResult(result, json, (value) => formatMember('removed', value.member))
  }
}
