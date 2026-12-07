import { basename, resolve as resolvePath, sep as pathSep } from 'node:path'
import type { CommandHandler } from '../dispatch/dispatch'
import type { RuntimeClient } from '../runtime/client'
import type { Repo } from '../../shared/repository/repo-types'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import type { FolderWorkspaceCreateResult } from '../../shared/folder-workspaces/folder-workspace-create'
import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import type { RepoWorkspaceMember } from '../../shared/project/groups/project-group-repo-workspaces'
import type { ArchiveHookOverride } from '../../shared/worktree/removal/archive-hook-removal-gate'
import { worktreeRemovalReplyTimeoutMs } from '../../shared/worktree/removal/archive-hook-removal-gate'
import { getFolderSourceRepos } from '../../shared/folder-workspaces/folder-workspace-source-repos'
import {
  resolveTaskFolderWorkspaceIdForWorktree,
  tryCreateMultiRepoProjectWorkspace
} from './task-folder-repo-membership'
import {
  folderIdOfSelector,
  folderWorkspaceKey
} from '../../shared/workspace/identity/workspace-scope'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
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
  const worktree = shown.result.worktree
  const parentKey = worktree.workspaceLineage?.parentWorkspaceKey
  const parentFolderId = parentKey ? folderIdOfSelector(parentKey) : undefined
  if (parentFolderId !== undefined) {
    return parentFolderId
  }
  const taskFolderId = await resolveTaskFolderWorkspaceIdForWorktree(client, worktree)
  if (taskFolderId) {
    return taskFolderId
  }
  throw new RuntimeClientError(
    'invalid_argument',
    '--worktree must name a multi-repo workspace (folder:<id> or TaskFolder) or a project worktree inside one.'
  )
}

async function resolveRepoId(client: RuntimeClient, flags: Flags): Promise<string> {
  const repo = getRequiredStringFlag(flags, 'repo')
  return (await client.call<{ repo: Repo }>('repo.show', { repo })).result.repo.id
}

function formatMember(verb: string, member: RepoWorkspaceMember): string {
  return `${verb}: ${member.repo}\npath: ${member.path}\nbranch: ${member.branch}`
}

function normalizeFsPath(value: string): string {
  const resolved = resolvePath(value).replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isInsideOrEqualPath(candidate: string, parent: string): boolean {
  const normCandidate = normalizeFsPath(candidate)
  const normParent = normalizeFsPath(parent)
  return normCandidate === normParent || normCandidate.startsWith(`${normParent}${pathSep}`)
}

function resolveProjectGroup(
  groups: readonly ProjectGroup[],
  selector: string | undefined,
  cwd: string
): ProjectGroup {
  const enabledGroups = groups.filter((group) => group.repoWorkspaces?.enabled && group.parentPath)
  if (selector) {
    const trimmed = selector.trim()
    let matches: ProjectGroup[]
    if (trimmed.startsWith('id:')) {
      const id = trimmed.slice('id:'.length)
      matches = groups.filter((group) => group.id === id)
    } else if (trimmed.startsWith('path:')) {
      const target = normalizeFsPath(trimmed.slice('path:'.length))
      matches = groups.filter(
        (group) => group.parentPath && normalizeFsPath(group.parentPath) === target
      )
    } else if (trimmed.startsWith('name:')) {
      const target = trimmed.slice('name:'.length).toLowerCase()
      matches = groups.filter((group) => group.name.toLowerCase() === target)
    } else {
      const lower = trimmed.toLowerCase()
      const targetPath = normalizeFsPath(trimmed)
      matches = groups.filter(
        (group) =>
          group.id === trimmed ||
          group.name.toLowerCase() === lower ||
          (group.parentPath ? normalizeFsPath(group.parentPath) === targetPath : false)
      )
    }
    if (matches.length === 0) {
      throw new RuntimeClientError('selector_not_found', `No project group matched "${selector}".`)
    }
    if (matches.length > 1) {
      throw new RuntimeClientError(
        'ambiguous_selector',
        `Multiple project groups matched "${selector}": ${matches.map((group) => `${group.name} (id:${group.id})`).join(', ')}. Pass --group id:<id>.`
      )
    }
    const group = matches[0]
    if (!group.repoWorkspaces?.enabled || !group.parentPath) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Project group "${group.name}" does not have multi-repo workspaces enabled. Turn it on in the group settings.`
      )
    }
    return group
  }

  const enclosing = enabledGroups
    .filter((group) => group.parentPath && isInsideOrEqualPath(cwd, group.parentPath))
    .sort((left, right) => (right.parentPath?.length ?? 0) - (left.parentPath?.length ?? 0))
  if (enclosing.length > 0) {
    return enclosing[0]
  }
  const available = enabledGroups.map((group) => `${group.name} (id:${group.id})`).join(', ')
  throw new RuntimeClientError(
    'selector_not_found',
    available
      ? `No multi-repo project group contains ${resolvePath(cwd)}. Pass --group <name|id|path> (available: ${available}).`
      : `No project group on this host has multi-repo workspaces enabled.`
  )
}

function resolveGroupRepoIds(
  group: ProjectGroup,
  groupRepos: readonly Repo[],
  reposFlag: string | undefined
): string[] {
  if (!reposFlag) {
    const defaults = (group.repoWorkspaces?.defaultRepoIds ?? []).filter((id) =>
      groupRepos.some((repo) => repo.id === id)
    )
    if (defaults.length === 0) {
      const names = groupRepos.map((repo) => repo.displayName).join(', ')
      throw new RuntimeClientError(
        'invalid_argument',
        `Group "${group.name}" has no default projects picked for multi-repo workspaces. Pass --repos <a,b> (available: ${names || 'none'}).`
      )
    }
    return defaults
  }
  const tokens = reposFlag
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  if (tokens.length === 0) {
    throw new RuntimeClientError('invalid_argument', '--repos requires at least one project.')
  }
  const resolvedIds: string[] = []
  for (const token of tokens) {
    let matches: Repo[]
    if (token.startsWith('id:')) {
      const id = token.slice('id:'.length)
      matches = groupRepos.filter((repo) => repo.id === id)
    } else if (token.startsWith('path:')) {
      const target = normalizeFsPath(token.slice('path:'.length))
      matches = groupRepos.filter((repo) => normalizeFsPath(repo.path) === target)
    } else if (token.startsWith('name:')) {
      const target = token.slice('name:'.length).toLowerCase()
      matches = groupRepos.filter((repo) => repo.displayName.toLowerCase() === target)
    } else {
      const lower = token.toLowerCase()
      matches = groupRepos.filter(
        (repo) =>
          repo.id === token ||
          repo.displayName.toLowerCase() === lower ||
          basename(repo.path).toLowerCase() === lower
      )
    }
    if (matches.length === 0) {
      const available = groupRepos.map((repo) => repo.displayName).join(', ')
      throw new RuntimeClientError(
        'selector_not_found',
        `Project "${token}" is not a Git project of group "${group.name}" (available: ${available || 'none'}).`
      )
    }
    if (matches.length > 1) {
      throw new RuntimeClientError(
        'ambiguous_selector',
        `Multiple projects in "${group.name}" matched "${token}": ${matches.map((repo) => `${repo.displayName} (id:${repo.id})`).join(', ')}.`
      )
    }
    if (!resolvedIds.includes(matches[0].id)) {
      resolvedIds.push(matches[0].id)
    }
  }
  return resolvedIds
}

function formatCreatedMultiRepo(value: FolderWorkspaceCreateResult): string {
  const { folderWorkspace } = value
  const lines = [
    `created: ${folderWorkspaceKey(folderWorkspace.id)}`,
    `name: ${folderWorkspace.name}`,
    `path: ${folderWorkspace.folderPath}`
  ]
  if (folderWorkspace.repoWorkspace?.branch) {
    lines.push(`branch: ${folderWorkspace.repoWorkspace.branch}`)
  }
  return lines.join('\n')
}

export const WORKTREE_REPO_MEMBERSHIP_HANDLERS: Record<string, CommandHandler> = {
  'worktree create-multi': async ({ flags, client, cwd, json }) => {
    const name = getRequiredStringFlag(flags, 'name').trim()
    if (!name) {
      throw new RuntimeClientError('invalid_argument', '--name cannot be blank.')
    }
    const groupSelector = getOptionalStringFlag(flags, 'group')
    const reposFlag = getOptionalStringFlag(flags, 'repos')
    const runHooks = flags.get('run-hooks') === true
    const [{ result: groupList }, { result: repoList }] = await Promise.all([
      client.call<{ groups: ProjectGroup[] }>('projectGroup.list'),
      client.call<{ repos: Repo[] }>('repo.list')
    ])
    let group: ProjectGroup | null = null
    try {
      group = resolveProjectGroup(groupList.groups, groupSelector, cwd)
    } catch (groupError) {
      const handled = await tryCreateMultiRepoProjectWorkspace({
        client,
        repos: repoList.repos,
        groupSelector,
        reposFlag,
        name,
        runHooks,
        cwd,
        json
      })
      if (handled) {
        return
      }
      throw groupError
    }
    const groupRepos = getFolderSourceRepos(repoList.repos, groupList.groups, group)
    const repoIds = resolveGroupRepoIds(group, groupRepos, reposFlag)
    const result = await client.call<FolderWorkspaceCreateResult>(
      'folderWorkspace.create',
      {
        projectGroupId: group.id,
        name,
        repoIds,
        setupDecision: runHooks ? 'run' : 'skip'
      },
      { timeoutMs: worktreeRemovalReplyTimeoutMs(runHooks) }
    )
    if (!json && result.result.warning) {
      console.error(`warning: ${result.result.warning}`)
    }
    printResult(result, json, formatCreatedMultiRepo)
  },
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
