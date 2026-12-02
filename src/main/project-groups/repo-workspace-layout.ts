import { posix, win32 } from 'node:path'
import { isWindowsAbsolutePathLike } from '../../shared/file-access/cross-platform-path'
import type { ProjectGroupRepoWorkspaces } from '../../shared/project/groups/project-group-repo-workspaces'
import {
  sanitizeWorktreeBranchName,
  sanitizeWorktreeName
} from '../ipc/worktrees/paths/worktree-name-sanitization'

export type RepoWorkspaceLayout = {
  folderPath: string
  branch: string
}

function pathOpsFor(parentPath: string): typeof posix {
  return isWindowsAbsolutePathLike(parentPath) ? win32 : posix
}

/** Where a new multi-repo workspace lives and which branch its worktrees share. */
export function resolveRepoWorkspaceLayout(args: {
  parentPath: string
  settings: Pick<ProjectGroupRepoWorkspaces, 'folderTemplate' | 'branchPrefix'>
  name: string
  gitPlatform?: NodeJS.Platform
}): RepoWorkspaceLayout {
  const pathOps = pathOpsFor(args.parentPath)
  const slug = sanitizeWorktreeName(args.name, args.gitPlatform)
  const groupFolder = pathOps.basename(pathOps.resolve(args.parentPath))
  const expanded = args.settings.folderTemplate
    .replaceAll('{parent}', args.parentPath)
    .replaceAll('{group}', groupFolder)
    .replaceAll('{name}', slug)
  const folderPath = pathOps.resolve(args.parentPath, expanded)
  if (pathOps.relative(pathOps.resolve(args.parentPath), folderPath) === '') {
    throw new Error('The workspace folder template resolves to the group folder itself.')
  }
  return {
    folderPath,
    branch: sanitizeWorktreeBranchName(
      `${args.settings.branchPrefix}${args.name}`,
      args.gitPlatform
    )
  }
}

/** The worktree of one project inside a multi-repo workspace folder: `<folder>/<project folder name>`. */
export function repoWorkspaceMemberPath(folderPath: string, repoPath: string): string {
  const pathOps = pathOpsFor(folderPath)
  return pathOps.join(
    folderPath,
    pathOpsFor(repoPath)
      .basename(repoPath)
      .replace(/\.git$/, '')
  )
}
