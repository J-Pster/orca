import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findRepositoryHoldingParent } from './repository-create-parent'

let root: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'create-parent-')))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function normalized(path: string | null): string | null {
  return path === null ? null : path.replace(/\\/g, '/').toLowerCase()
}

describe('findRepositoryHoldingParent', () => {
  it('names the repository a chosen location already belongs to', async () => {
    const repo = join(root, 'site')
    mkdirSync(join(repo, 'docs'), { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: repo })

    expect(normalized(await findRepositoryHoldingParent(repo))).toBe(normalized(repo))
    expect(normalized(await findRepositoryHoldingParent(join(repo, 'docs')))).toBe(normalized(repo))
  })

  it('allows a plain folder and a location that does not exist yet', async () => {
    const plain = join(root, 'projects')
    mkdirSync(plain)

    expect(await findRepositoryHoldingParent(plain)).toBeNull()
    expect(await findRepositoryHoldingParent(join(root, 'missing'))).toBeNull()
  })
})
