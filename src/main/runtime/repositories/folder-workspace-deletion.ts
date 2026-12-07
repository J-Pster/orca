import { isRepoOnCatalogHost } from '../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { projectGroupHookOwner } from '../../../shared/workspace-setup/hooks/workspace-hook-owner'
import type {
  ArchiveHookOverride,
  ArchiveHookSkipped
} from '../../../shared/worktree/removal/archive-hook-removal-gate'
import { UNSAVED_DRAFTS_REMOVAL_REFUSAL } from '../../../shared/worktree/removal/removal'
import { botHomeFolder } from '../../bots/bot-home'
import { hasEffectiveArchiveScriptAsync } from '../../workspace-hooks/archive-hook-config-lookup'
import { gateFolderWorkspaceRemovalOnArchiveHook } from '../../workspaces/removal/folder-workspace-archive-hook'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import {
  assertWslMoveProjectWritable,
  isLocalWslMoveRow
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import {
  assertUniqueIdWhenRequired,
  type FolderWorkspaceMutationOptions
} from './folder-workspace-unique-id-mutation'
import type { RuntimeProjectGroupDependencies } from './runtime-project-group-controller'
import { repoWorkspaceHookEnv } from '../../../shared/project/groups/project-group-repo-workspaces'
import type { RepoWorkspaceCheckout } from './repo-workspace-deletion'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'

function hasRepoWorkspace(
  workspace: FolderWorkspace | undefined
): workspace is FolderWorkspace & { repoWorkspace: { branch: string } } {
  return workspace?.repoWorkspace !== undefined
}

/**
 * Removes each worktree and its branch; throws when any stays, so the folder and row stay too.
 * Runs before the folder's watcher gate: that gate fences every removal under the folder.
 */
async function removeRepoWorkspaceCheckouts(
  deps: RuntimeProjectGroupDependencies,
  workspace: FolderWorkspace & { repoWorkspace: { branch: string } },
  checkouts: readonly RepoWorkspaceCheckout[],
  force: boolean
): Promise<void> {
  if (!deps.managedWorktrees) {
    throw new Error('runtime_unavailable')
  }
  const { assertRepoWorkspaceRemovable, unlinkDirectoryLinksIn, discardWorkspaceBranch } =
    await import('./repo-workspace-deletion')
  if (!force) {
    // Checked again here: the archive script and the stopped terminals may have left new work.
    await assertRepoWorkspaceRemovable(workspace.folderPath, checkouts)
  }
  const kept: string[] = []
  for (const checkout of checkouts) {
    try {
      await unlinkDirectoryLinksIn(checkout.path)
      await deps.managedWorktrees.removeManagedWorktree(`id:${checkout.worktreeId}`, {
        deleteBranch: true,
        force,
        waitForBackgroundRemoval: true
      })
      if (force) {
        await discardWorkspaceBranch(checkout, workspace.repoWorkspace.branch)
      }
    } catch (error) {
      kept.push(`${checkout.repo} (${error instanceof Error ? error.message : String(error)})`)
    }
  }
  if (kept.length > 0) {
    throw new Error(
      `The workspace and its folder were kept because these worktrees could not be removed: ${kept.join('; ')}.`
    )
  }
}

export type FolderWorkspaceDeleteOptions = FolderWorkspaceMutationOptions & {
  runHooks?: boolean
  allowFailedArchiveHook?: boolean
  /** Bot homes are torn down by the bot's own delete, which checks for unsaved drafts only before it starts. */
  discardUnsavedDrafts?: boolean
  /** Internal-only: bot and bot-group teardown may remove their own home folder workspace. */
  allowBotHome?: boolean
  /** Multi-repo workspace: discard uncommitted work and unmerged commits in its checkouts. */
  force?: boolean
  assertNoLiveChildWorker?: (targetId: string) => void
}

function hasUnsavedDraft(
  store: NonNullable<ReturnType<RuntimeProjectGroupDependencies['getStore']>>,
  ownerKey: string
): boolean {
  return (store.getWorkspaceSessionHostIds?.() ?? []).some((hostId) =>
    store
      .getWorkspaceSession?.(hostId)
      ?.openFilesByWorktree?.[ownerKey]?.some((file) => file.dirtyDraftContent !== undefined)
  )
}

/** For the bot delete, before it starts: refuses when its listed home's session holds unsaved editor text. */
export function refuseUnsavedFolderDrafts(
  store: NonNullable<ReturnType<RuntimeProjectGroupDependencies['getStore']>>,
  folderWorkspaceId: string
): void {
  const listed = store.getFolderWorkspaces?.().some((entry) => entry.id === folderWorkspaceId)
  if (listed && hasUnsavedDraft(store, folderWorkspaceKey(folderWorkspaceId))) {
    throw new Error(UNSAVED_DRAFTS_REMOVAL_REFUSAL)
  }
}

export async function deleteFolderWorkspaceRow(
  deps: RuntimeProjectGroupDependencies,
  folderWorkspaceId: string,
  options: FolderWorkspaceDeleteOptions
): Promise<{
  deleted: boolean
  archiveHookOverride?: ArchiveHookOverride
  archiveHookSkipped?: ArchiveHookSkipped
}> {
  const store = deps.getStore()
  if (!store?.removeFolderWorkspace) {
    throw new Error('runtime_unavailable')
  }
  assertUniqueIdWhenRequired(store, folderWorkspaceId, options)
  const workspace = store.getFolderWorkspaces?.().find((entry) => entry.id === folderWorkspaceId)
  if (options.requireUniqueId && !workspace) {
    return { deleted: false }
  }
  const local = workspace && isLocalWslMoveRow(workspace)
  if (workspace && !options.allowBotHome) {
    const bots = store.getBotsIncludingPending?.() ?? store.getBots?.()
    if (
      bots?.some(
        (bot) =>
          bot.folderWorkspaceId === folderWorkspaceId ||
          (local && bot.folderWorkspaceId === bot.id && botHomeFolder(bot) === workspace.folderPath)
      )
    ) {
      throw new Error('Cannot delete a bot home folder workspace directly. Delete the bot instead.')
    }
    if (await deps.isBotGroupHome?.(folderWorkspaceId)) {
      throw new Error(
        'Cannot delete a bot group home folder workspace directly. Delete the bot group instead.'
      )
    }
  }
  if (local) {
    assertWslMoveProjectWritable(store, { folderWorkspaceId })
  }
  // The purge drops the session's unsaved editor text, which lives nowhere else; desktop blocks first.
  // Checked again before the purge: a draft can land while the archive hook or teardown runs.
  const refuseUnsavedDrafts = (): void => {
    if (
      workspace &&
      !options.discardUnsavedDrafts &&
      hasUnsavedDraft(store, folderWorkspaceKey(folderWorkspaceId))
    ) {
      throw new Error(UNSAVED_DRAFTS_REMOVAL_REFUSAL)
    }
  }
  refuseUnsavedDrafts()
  // A multi-repo workspace owns the worktrees in its folder: refuse before anything runs when any
  // holds work that is not in its base branch yet, unless the caller chose to discard it.
  const repoWorkspace = hasRepoWorkspace(workspace) ? workspace : undefined
  let checkouts: RepoWorkspaceCheckout[] = []
  if (repoWorkspace) {
    const deletion = await import('./repo-workspace-deletion')
    checkouts = await deletion.listRepoWorkspaceCheckouts(store, repoWorkspace)
    if (!options.force) {
      await deletion.assertRepoWorkspaceRemovable(repoWorkspace.folderPath, checkouts)
    }
  }
  let gate:
    | Awaited<ReturnType<RuntimeProjectGroupDependencies['acquireFileWatcherRemoval']>>
    | undefined
  let cleanupState: void | Promise<void> = undefined
  let archiveHookOverride: ArchiveHookOverride | undefined
  let archiveHookSkipped: ArchiveHookSkipped | undefined
  try {
    if (workspace) {
      const worktreeId = folderWorkspaceKey(folderWorkspaceId)
      if (!options.allowBotHome) {
        options.assertNoLiveChildWorker?.(worktreeId)
      }
      const group = store
        .getProjectGroups?.()
        .find((entry) => entry.id === workspace.projectGroupId)
      const owner = group && projectGroupHookOwner(group)
      if (owner) {
        archiveHookOverride = await gateFolderWorkspaceRemovalOnArchiveHook({
          repo: owner,
          worktreeId,
          displayName: workspace.name,
          workspacePath: workspace.folderPath,
          ...(repoWorkspace
            ? {
                cwd: repoWorkspace.folderPath,
                extraEnv: repoWorkspaceHookEnv(
                  repoWorkspace.folderPath,
                  checkouts.map(({ repo, path, branch, base }) => ({ repo, path, branch, base }))
                )
              }
            : {}),
          runArchive: options.runHooks === true,
          allowFailure: options.allowFailedArchiveHook === true,
          runtimeTarget: () => undefined
        })
        if (
          options.runHooks !== true &&
          isRepoOnCatalogHost(owner) &&
          (await hasEffectiveArchiveScriptAsync(owner, undefined, {
            canReadFilesystem: async () => !(await blockedWslDistroForPath(owner.path))
          }))
        ) {
          archiveHookSkipped = { reason: 'skipped' }
        }
      }
      // Mixed-host groups have no single PTY target; skip the sweep so forgetting still succeeds.
      let connectionId: string | null | undefined
      try {
        connectionId = deps.resolveFolderConnectionId(workspace)
      } catch (error) {
        console.warn(`[folder-workspace] skipping PTY teardown for ${worktreeId}:`, error)
      }
      if (repoWorkspace) {
        // Folder terminals may sit inside a checkout; stop them before its worktree goes.
        if (connectionId !== undefined) {
          await deps.teardownFolderWorkspacePtys(worktreeId, connectionId)
        }
        refuseUnsavedDrafts()
        await removeRepoWorkspaceCheckouts(deps, repoWorkspace, checkouts, options.force === true)
      }
      if (connectionId !== undefined) {
        gate = await deps.acquireFileWatcherRemoval(workspace.folderPath, connectionId ?? undefined)
        await deps.teardownFolderWorkspacePtys(worktreeId, connectionId)
      }
      // Twins share every record keyed by the id, so a twin added during teardown stops the delete here.
      assertUniqueIdWhenRequired(
        store,
        folderWorkspaceId,
        options,
        'Its terminals may already be stopped; nothing else was changed.'
      )
      refuseUnsavedDrafts()
      if (repoWorkspace) {
        const { removeRepoWorkspaceFolder } = await import('./repo-workspace-deletion')
        const { trashRepoWorkspaceFolder } = await import('./repo-workspace-recycle-bin')
        await removeRepoWorkspaceFolder(repoWorkspace.folderPath, trashRepoWorkspaceFolder)
      }
      // Fired here (timing unchanged) but awaited at the end: the delete may
      // only resolve after the purge has landed. `folder:<uuid>` ids parse to
      // no filesystem path, so the pretrust drop inside the purge skips here —
      // safe: the folder itself stays and sibling workspaces may share its path.
      cleanupState = deps.cleanupRemovedFolderWorkspaceState(worktreeId)
    }
    const deleted = store.removeFolderWorkspace(folderWorkspaceId)
    if (deleted) {
      deps.notifyReposChanged()
      // The same removal a worktree announces, so its consumers end work held there too.
      if (workspace) {
        deps.emitWorktreeLifecycle({
          kind: 'removed',
          worktreeId: folderWorkspaceKey(folderWorkspaceId),
          path: workspace.folderPath,
          ...(workspace.executionHostId ? { hostId: workspace.executionHostId } : {})
        })
      }
    }
    await cleanupState
    return {
      deleted,
      ...(archiveHookOverride ? { archiveHookOverride } : {}),
      ...(archiveHookSkipped ? { archiveHookSkipped } : {})
    }
  } finally {
    await gate?.finish(false)
  }
}
