import type { WorkspaceAttachmentMutation } from '../../../shared/workspace-attachments/workspace-attachment-mutation'
import type { DiffCommentBaseMutation } from '../../../shared/file-review/diff-comment-mutation'
import type { FolderWorkspaceCreateResult } from '../../../shared/folder-workspaces/folder-workspace-create'
import type { RuntimeGroupFolderCreateInput } from '../workspaces/creation/runtime-group-folder-setup'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { RuntimeWorktreeLifecycleEvent } from '../workspaces/lifecycle/worktree-lifecycle-event'
import type { RuntimeManagedWorktreeCreateArgs } from '../workspaces/creation/runtime-managed-worktree-create-types'
import type { CreateWorktreeResult } from '../../../shared/worktree/create-types'
import type { RemoveManagedWorktreeOptions } from '../workspaces/catalog/runtime-worktree-selection'

export type RepoWorkspaceWorktrees = {
  createManagedWorktree(args: RuntimeManagedWorktreeCreateArgs): Promise<CreateWorktreeResult>
  removeManagedWorktree(selector: string, options: RemoveManagedWorktreeOptions): Promise<unknown>
}

export type RuntimeProjectGroupDependencies = {
  getStore: () => RuntimeStore | null
  // `connectionId` narrows twins by their SSH target; undefined keeps the plain selector.
  resolveRepo: (selector: string, connectionId?: string | null) => Promise<Repo>
  notifyReposChanged: () => void
  resolveFolderConnectionId: (workspace: FolderWorkspace) => string | null
  teardownFolderWorkspacePtys: (worktreeId: string, connectionId: string | null) => Promise<void>
  acquireFileWatcherRemoval: (
    path: string,
    connectionId?: string
  ) => Promise<{ finish(removed: boolean): Promise<void> }>
  cleanupRemovedFolderWorkspaceState: (worktreeId: string) => void | Promise<void>
  emitWorktreeLifecycle: (event: RuntimeWorktreeLifecycleEvent) => void
  isBotGroupHome?: (folderWorkspaceId: string) => boolean | Promise<boolean>
  /** Multi-repo workspaces create and roll back their projects' worktrees through these. */
  managedWorktrees?: RepoWorkspaceWorktrees
  finishFolderCreation?: (
    input: RuntimeGroupFolderCreateInput,
    group: ProjectGroup,
    workspace: FolderWorkspace
  ) => Promise<FolderWorkspaceCreateResult>
}

export type FolderWorkspaceUpdates = Partial<
  Pick<
    FolderWorkspace,
    | 'name'
    | 'folderPath'
    | 'linkedTask'
    | 'linkedItems'
    | 'linkedTaskSourceContext'
    | 'comment'
    | 'isArchived'
    | 'isUnread'
    | 'isPinned'
    | 'sortOrder'
    | 'manualOrder'
    | 'workspaceStatus'
    | 'createdWithAgent'
    | 'pendingFirstAgentMessageRename'
    | 'firstAgentMessageRenameError'
    | 'lastActivityAt'
    | 'diffComments'
  >
> &
  WorkspaceAttachmentMutation &
  DiffCommentBaseMutation
