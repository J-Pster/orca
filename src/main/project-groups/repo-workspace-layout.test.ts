import { describe, expect, it } from 'vitest'
import { repoWorkspaceMemberPath, resolveRepoWorkspaceLayout } from './repo-workspace-layout'

const settings = { folderTemplate: '{parent}/../{group}-ws-{name}', branchPrefix: 'ws/' }

describe('resolveRepoWorkspaceLayout', () => {
  it('puts the default folder next to a Windows group folder', () => {
    expect(
      resolveRepoWorkspaceLayout({
        parentPath: 'C:\\Repos\\platform-repos',
        settings,
        name: 'login fix',
        gitPlatform: 'win32'
      })
    ).toEqual({ folderPath: 'C:\\Repos\\platform-repos-ws-login-fix', branch: 'ws/login-fix' })
  })

  it('resolves a posix group folder and a custom template', () => {
    expect(
      resolveRepoWorkspaceLayout({
        parentPath: '/home/me/acme',
        settings: { folderTemplate: '{parent}/../acme-ws-{name}', branchPrefix: '' },
        name: 'api',
        gitPlatform: 'linux'
      })
    ).toEqual({ folderPath: '/home/me/acme-ws-api', branch: 'api' })
  })

  it('cannot escape through the name', () => {
    const layout = resolveRepoWorkspaceLayout({
      parentPath: '/home/me/acme',
      settings,
      name: '../../etc',
      gitPlatform: 'linux'
    })
    expect(layout.folderPath).toBe('/home/me/acme-ws-etc')
  })

  it('refuses a template that resolves to the group folder', () => {
    expect(() =>
      resolveRepoWorkspaceLayout({
        parentPath: '/home/me/acme',
        settings: { folderTemplate: '{parent}', branchPrefix: 'ws/' },
        name: 'x',
        gitPlatform: 'linux'
      })
    ).toThrow(/group folder itself/)
  })
})

describe('repoWorkspaceMemberPath', () => {
  it('names the member after the project folder', () => {
    expect(repoWorkspaceMemberPath('I:\\Repos\\g-ws-a', 'I:\\Repos\\g\\api.git')).toBe(
      'I:\\Repos\\g-ws-a\\api'
    )
    expect(repoWorkspaceMemberPath('/r/g-ws-a', '/r/g/web')).toBe('/r/g-ws-a/web')
  })
})
