import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  assertRepoWorkspaceRemovable,
  discardWorkspaceBranch,
  findUnsavedWork,
  removeRepoWorkspaceFolder,
  unlinkDirectoryLinksIn,
  type RepoWorkspaceCheckout
} from './repo-workspace-deletion'

let root: string
let checkout: RepoWorkspaceCheckout

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'repo-ws-'))
  const repo = join(root, 'api')
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(
    repo,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'init'
  )
  const path = join(root, 'g-ws-a', 'api')
  git(repo, 'worktree', 'add', '-q', '-b', 'ws/a', path, 'main')
  checkout = {
    worktreeId: `r::${path}`,
    repoId: 'r',
    repo: 'api',
    repoPath: repo,
    path,
    branch: 'ws/a',
    base: 'main'
  }
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('repo workspace removal preflight', () => {
  it('passes a clean checkout whose branch is in its base', async () => {
    expect(await findUnsavedWork(checkout)).toEqual([])
  })

  it('refuses untracked files and unmerged commits', async () => {
    writeFileSync(join(checkout.path, 'new.txt'), 'x')
    expect(await findUnsavedWork(checkout)).toEqual(['1 uncommitted or untracked file'])
    git(checkout.path, 'add', '.')
    git(checkout.path, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'work')
    expect(await findUnsavedWork(checkout)).toEqual(['1 commit not in main'])
    await expect(assertRepoWorkspaceRemovable(join(root, 'g-ws-a'), [checkout])).rejects.toThrow(
      /Nothing was deleted.*api: 1 commit not in main/
    )
  })

  it('refuses a checkout in the folder whose project left the group', async () => {
    const folder = join(root, 'g-ws-a')
    await expect(assertRepoWorkspaceRemovable(folder, [checkout])).resolves.toBeUndefined()
    await expect(assertRepoWorkspaceRemovable(folder, [])).rejects.toThrow(
      /Nothing was deleted.*api: a git checkout of a project no longer in this group/
    )
  })

  it("measures a checkout without a recorded base against its project's default branch", async () => {
    const unrecorded = { ...checkout, base: '' }
    expect(await findUnsavedWork(unrecorded)).toEqual([])
    git(
      checkout.path,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@t',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'work'
    )
    expect(await findUnsavedWork(unrecorded)).toEqual(['1 commit not in main'])
    git(checkout.repoPath, 'merge', '-q', '--ff-only', 'ws/a')
    expect(await findUnsavedWork(unrecorded)).toEqual([])
  })

  it('refuses a checkout with no recorded base and no default branch', async () => {
    git(checkout.repoPath, 'branch', '-q', '-m', 'main', 'trunk')
    expect(await findUnsavedWork({ ...checkout, base: '' })).toEqual(['no base branch for ws/a'])
  })
})

describe('discardWorkspaceBranch', () => {
  it('deletes the workspace branch even with commits not in its base', async () => {
    git(
      checkout.path,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@t',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'work'
    )
    git(checkout.repoPath, 'worktree', 'remove', '--force', checkout.path)
    await discardWorkspaceBranch(checkout, 'ws/a')
    await discardWorkspaceBranch(checkout, 'ws/a')
    expect(
      execFileSync('git', ['branch', '--list', 'ws/a'], { cwd: checkout.repoPath }).toString()
    ).toBe('')
  })

  it('keeps a branch the checkout switched to that is not the workspace branch', async () => {
    git(checkout.path, 'switch', '-q', '-c', 'feature/mine')
    git(checkout.repoPath, 'worktree', 'remove', '--force', checkout.path)
    await discardWorkspaceBranch({ ...checkout, branch: 'feature/mine' }, 'ws/a')
    expect(
      execFileSync('git', ['branch', '--list', 'feature/mine'], {
        cwd: checkout.repoPath
      }).toString()
    ).toContain('feature/mine')
  })
})

describe('removeRepoWorkspaceFolder', () => {
  it('deletes the folder without deleting what a link inside points to', async () => {
    const outside = join(root, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'keep.txt'), 'x')
    const folder = join(root, 'g-ws-b')
    mkdirSync(join(folder, 'web'), { recursive: true })
    symlinkSync(outside, join(folder, 'web', 'node_modules'), 'dir')
    await removeRepoWorkspaceFolder(folder)
    expect(existsSync(folder)).toBe(false)
    expect(existsSync(join(outside, 'keep.txt'))).toBe(true)
  })

  it('moves what is left to the recycle bin when the host has one', async () => {
    const folder = join(root, 'g-ws-trash')
    mkdirSync(folder)
    writeFileSync(join(folder, 'notes.md'), 'x')
    const trashed: string[] = []
    await removeRepoWorkspaceFolder(folder, async (path) => {
      trashed.push(path)
      rmSync(path, { recursive: true, force: true })
      return true
    })
    expect(trashed).toEqual([folder])
    expect(existsSync(folder)).toBe(false)
  })

  it(
    'deletes the folder when the recycle bin refuses it',
    async () => {
      const folder = join(root, 'g-ws-refused')
      mkdirSync(folder)
      writeFileSync(join(folder, 'notes.md'), 'x')
      await removeRepoWorkspaceFolder(folder, async () => {
        throw new Error('Failed to move item to trash')
      })
      expect(existsSync(folder)).toBe(false)
    },
    // The refused recycle bin is retried for about 5 s before the folder is deleted.
    15_000
  )

  it('deletes the folder when the host has no recycle bin', async () => {
    const folder = join(root, 'g-ws-headless')
    mkdirSync(folder)
    writeFileSync(join(folder, 'notes.md'), 'x')
    await removeRepoWorkspaceFolder(folder, async () => false)
    expect(existsSync(folder)).toBe(false)
  })

  it('waits for a process that still has the folder as its working directory', async () => {
    const folder = join(root, 'g-ws-busy')
    mkdirSync(folder)
    // On Windows a live process whose cwd is the folder makes rmdir fail with EBUSY.
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600)'], { cwd: folder })
    await new Promise((resolve) => child.once('spawn', resolve))
    await removeRepoWorkspaceFolder(folder)
    expect(existsSync(folder)).toBe(false)
  })
})

describe('unlinkDirectoryLinksIn', () => {
  it('drops directory links in a checkout and keeps what they point to', async () => {
    const outside = join(root, 'shared-modules')
    mkdirSync(join(outside, 'pkg'), { recursive: true })
    symlinkSync(outside, join(checkout.path, 'node_modules'), 'dir')
    await unlinkDirectoryLinksIn(checkout.path)
    expect(existsSync(join(checkout.path, 'node_modules'))).toBe(false)
    expect(existsSync(join(outside, 'pkg'))).toBe(true)
    expect(existsSync(join(checkout.path, '.git'))).toBe(true)
  })
})
