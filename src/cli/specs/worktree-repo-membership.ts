import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const WORKSPACE_SELECTOR_NOTE =
  '--worktree names the multi-repo workspace (folder:<id>), or any project worktree inside it, so an agent working in one of its checkouts can pass --worktree current.'

export const WORKTREE_REPO_MEMBERSHIP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['worktree', 'create-multi'],
    summary: 'Create a multi-repo workspace for a project group',
    usage:
      'orca worktree create-multi --name <name> [--group <name|id|path>] [--repos <a,b>] [--run-hooks] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'group', 'repos', 'run-hooks'],
    notes: [
      'Creates a new workspace folder from the group template with one worktree per selected project on a shared branch.',
      'Omit --group when running inside a multi-repo project group folder; omit --repos to use the projects picked by default in the group settings.',
      "--run-hooks runs the group's setup script after creating the worktrees (ORCA_WORKSPACE_DIR and ORCA_WORKSPACE_REPOS are set). Without it, no script runs."
    ],
    examples: [
      'orca worktree create-multi --name bid-1234-fix --run-hooks --json',
      'orca worktree create-multi --group "BidChex Repos" --name bid-1234-fix --repos bidchex-backend,bidchex-frontend --run-hooks --json'
    ]
  },
  {
    path: ['worktree', 'add-repo'],
    summary: 'Add a project of the group to a multi-repo workspace',
    usage: 'orca worktree add-repo --worktree <selector> --repo <selector> [--run-hooks] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'repo', 'run-hooks'],
    notes: [
      WORKSPACE_SELECTOR_NOTE,
      "Creates the project's worktree in the workspace folder, on the workspace branch, from the project's base branch. The project must belong to the workspace's group.",
      "--run-hooks runs the group's setup script for the added project (ORCA_WORKSPACE_ADDED_REPO names it). Without it, no script runs."
    ],
    examples: [
      'orca worktree add-repo --worktree current --repo bidchex-mobile --json',
      'orca worktree add-repo --worktree folder:abc123 --repo name:api --run-hooks'
    ]
  },
  {
    path: ['worktree', 'remove-repo'],
    destructive: true,
    summary: 'Remove one project from a multi-repo workspace',
    usage:
      'orca worktree remove-repo --worktree <selector> --repo <selector> [--force] [--run-hooks] [--allow-failed-archive-hook] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'worktree',
      'repo',
      'force',
      'run-hooks',
      'allow-failed-archive-hook'
    ],
    notes: [
      WORKSPACE_SELECTOR_NOTE,
      "Refuses, and removes nothing, while the project's checkout has uncommitted changes or commits that are not in its base branch (its recorded base, or the project's default branch when none is recorded). --force removes it anyway and discards that work: pass it only when the user asked to discard it.",
      "Removes the project's worktree and its workspace branch; the other projects and the workspace folder stay.",
      "--run-hooks first runs the group's archive script for the removed project (ORCA_WORKSPACE_REMOVED_REPO names it). A failing archive script stops the removal unless --allow-failed-archive-hook is also passed."
    ],
    examples: [
      'orca worktree remove-repo --worktree current --repo bidchex-mobile --run-hooks --json',
      'orca worktree remove-repo --worktree folder:abc123 --repo name:api'
    ]
  }
]
