import { basename, resolve as resolvePath, sep as pathSep } from 'node:path'
import type { Project, ProjectMember } from '../../shared/project/project-types'
import { isMultiRepoProject } from '../../shared/project/multi-repo-project'
import type { Repo } from '../../shared/repository/repo-types'
import type { CreateWorktreeResult } from '../../shared/worktree/create-types'
import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { findContainingTaskFolderRow } from '../../shared/worktree/lineage/task-folder-lineage-parents'
import { worktreeRemovalReplyTimeoutMs } from '../../shared/worktree/removal/archive-hook-removal-gate'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

export type MultiRepoProjectTarget = {
  project: Project
  anchorRepo: Repo
  gitMembers: ProjectMember[]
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

export function resolveMultiRepoProjectTarget(
  projects: readonly Project[],
  repos: readonly Repo[],
  selector: string | undefined,
  cwd: string
): MultiRepoProjectTarget | null {
  const repoById = new Map(repos.map((repo) => [repo.id, repo]))
  const candidates: MultiRepoProjectTarget[] = []
  for (const project of projects) {
    const anchorRepo = (project.sourceRepoIds ?? []).map((id) => repoById.get(id)).find(Boolean)
    if (!anchorRepo || !isMultiRepoProject(project, anchorRepo)) {
      continue
    }
    const gitMembers = (project.members ?? []).filter(
      (member) => member.kind === 'git' && member.repoId !== anchorRepo.id
    )
    if (gitMembers.length === 0) {
      continue
    }
    candidates.push({ project, anchorRepo, gitMembers })
  }
  if (candidates.length === 0) {
    return null
  }
  if (selector) {
    const trimmed = selector.trim()
    let matches: MultiRepoProjectTarget[]
    if (trimmed.startsWith('id:')) {
      const id = trimmed.slice('id:'.length)
      matches = candidates.filter((c) => c.project.id === id || c.anchorRepo.id === id)
    } else if (trimmed.startsWith('path:')) {
      const target = normalizeFsPath(trimmed.slice('path:'.length))
      matches = candidates.filter((c) => normalizeFsPath(c.anchorRepo.path) === target)
    } else if (trimmed.startsWith('name:')) {
      const target = trimmed.slice('name:'.length).toLowerCase()
      matches = candidates.filter(
        (c) =>
          c.project.displayName.toLowerCase() === target ||
          c.anchorRepo.displayName.toLowerCase() === target
      )
    } else {
      const lower = trimmed.toLowerCase()
      const targetPath = normalizeFsPath(trimmed)
      matches = candidates.filter(
        (c) =>
          c.project.id === trimmed ||
          c.anchorRepo.id === trimmed ||
          c.project.displayName.toLowerCase() === lower ||
          c.anchorRepo.displayName.toLowerCase() === lower ||
          normalizeFsPath(c.anchorRepo.path) === targetPath
      )
    }
    if (matches.length === 1) {
      return matches[0]
    }
    if (matches.length > 1) {
      throw new RuntimeClientError(
        'ambiguous_selector',
        `Multiple multi-repo projects matched "${selector}": ${matches.map((c) => `${c.project.displayName} (id:${c.anchorRepo.id})`).join(', ')}.`
      )
    }
    return null
  }
  const enclosing = candidates
    .filter((c) => isInsideOrEqualPath(cwd, c.anchorRepo.path))
    .sort((left, right) => right.anchorRepo.path.length - left.anchorRepo.path.length)
  return enclosing[0] ?? null
}

export function resolveProjectMemberIds(
  target: MultiRepoProjectTarget,
  reposFlag: string | undefined
): string[] | undefined {
  if (!reposFlag) {
    return undefined
  }
  const tokens = reposFlag
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  if (tokens.length === 0) {
    throw new RuntimeClientError('invalid_argument', '--repos requires at least one project.')
  }
  const resolved: string[] = []
  for (const token of tokens) {
    let matches: ProjectMember[]
    if (token.startsWith('id:')) {
      const id = token.slice('id:'.length)
      matches = target.gitMembers.filter((m) => m.id === id || m.repoId === id)
    } else if (token.startsWith('path:')) {
      const targetPath = normalizeFsPath(token.slice('path:'.length))
      matches = target.gitMembers.filter(
        (m) => m.sourcePath && normalizeFsPath(m.sourcePath) === targetPath
      )
    } else if (token.startsWith('name:')) {
      const name = token.slice('name:'.length).toLowerCase()
      matches = target.gitMembers.filter((m) => m.displayName.toLowerCase() === name)
    } else {
      const lower = token.toLowerCase()
      matches = target.gitMembers.filter(
        (m) =>
          m.id === token ||
          m.repoId === token ||
          m.displayName.toLowerCase() === lower ||
          (m.sourcePath ? basename(m.sourcePath).toLowerCase() === lower : false)
      )
    }
    if (matches.length === 0) {
      const available = target.gitMembers.map((m) => m.displayName).join(', ')
      throw new RuntimeClientError(
        'selector_not_found',
        `Project "${token}" is not a Git member of "${target.project.displayName}" (available: ${available || 'none'}).`
      )
    }
    if (matches.length > 1) {
      throw new RuntimeClientError(
        'ambiguous_selector',
        `Multiple members in "${target.project.displayName}" matched "${token}".`
      )
    }
    if (!resolved.includes(matches[0].id)) {
      resolved.push(matches[0].id)
    }
  }
  return resolved
}

export function formatCreatedTaskFolder(value: CreateWorktreeResult): string {
  const { worktree } = value
  const lines = [
    `created: ${worktree.id}`,
    `name: ${worktree.displayName}`,
    `path: ${worktree.taskFolderRoot ?? worktree.path}`
  ]
  if (worktree.branch) {
    lines.push(`branch: ${worktree.branch}`)
  }
  return lines.join('\n')
}

export async function resolveTaskFolderWorkspaceIdForWorktree(
  client: RuntimeClient,
  worktree: RuntimeWorktreeRecord
): Promise<string | undefined> {
  if (worktree.taskFolderRoot) {
    return worktree.id
  }
  const listed = await client.call<{ worktrees: RuntimeWorktreeRecord[] }>('worktree.list')
  return findContainingTaskFolderRow(worktree, listed.result.worktrees)?.id
}

export async function tryCreateMultiRepoProjectWorkspace(args: {
  client: RuntimeClient
  repos: readonly Repo[]
  groupSelector: string | undefined
  reposFlag: string | undefined
  name: string
  runHooks: boolean
  cwd: string
  json: boolean
}): Promise<boolean> {
  const emptyProjects: Project[] = []
  const { result: projectList } = await args.client
    .call<{ projects: Project[] }>('project.list')
    .catch(() => ({ result: { projects: emptyProjects } }))
  const multiRepoProject = resolveMultiRepoProjectTarget(
    projectList.projects,
    args.repos,
    args.groupSelector,
    args.cwd
  )
  if (!multiRepoProject) {
    return false
  }
  const memberIds = resolveProjectMemberIds(multiRepoProject, args.reposFlag)
  const created = await args.client.call<CreateWorktreeResult>(
    'worktree.create',
    {
      repo: `id:${multiRepoProject.anchorRepo.id}`,
      name: args.name,
      ...(memberIds ? { memberIds } : {}),
      setupDecision: args.runHooks ? 'run' : 'skip'
    },
    { timeoutMs: worktreeRemovalReplyTimeoutMs(args.runHooks) }
  )
  printResult(created, args.json, formatCreatedTaskFolder)
  return true
}
