import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiMemoryProviderConfig } from '../../../shared/ai-memory/ai-memory-types'
import { AiMemoryService } from '../ai-memory-service'
import { detectAkitaAuthToken, resolveAkitaAuthToken } from './akita-ai-memory-auth'
import { AkitaAiMemoryProvider } from './akita-ai-memory-provider'

type RunProcessMock = (
  spec: { program: string; args: string[]; env?: NodeJS.ProcessEnv },
  mode: string
) => Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>

const runProcessMock = vi.hoisted(() =>
  vi.fn<RunProcessMock>(async (_spec) => ({
    code: 0,
    stdout: 'ai-memory 3.7.3\n',
    stderr: '',
    timedOut: false
  }))
)

vi.mock('@orca/process-host', () => ({
  runProcess: runProcessMock
}))

const tempDirs: string[] = []
const activeServers: http.Server[] = []

async function createTempDir(): Promise<string> {
  const rawTmp = os.tmpdir()
  const baseTmp =
    process.platform === 'win32' && /appdata[\\/]roaming[\\/]orca/i.test(rawTmp)
      ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Temp')
      : rawTmp
  const dir = await mkdtemp(path.join(baseTmp, 'orca-ai-memory-auth-test-'))
  tempDirs.push(dir)
  return dir
}

async function startAuthEnforcingServer(expectedToken: string): Promise<{
  serverUrl: string
  seenAuthHeaders: (string | undefined)[]
}> {
  const seenAuthHeaders: (string | undefined)[] = []
  const server = http.createServer((req, res) => {
    const url = req.url ?? '/'
    if (url === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('ok\n')
      return
    }
    seenAuthHeaders.push(req.headers.authorization)
    if (req.headers.authorization !== `Bearer ${expectedToken}`) {
      res.writeHead(401, { 'Content-Type': 'text/plain' })
      res.end('auth required\n')
      return
    }
    if (url === '/admin/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ version: '3.7.3', counts: { pages_latest: 3 } }))
      return
    }
    if (url === '/api/v1/projects') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          projects: [{ workspace_name: 'default', project_name: 'orca', page_count: 3 }]
        })
      )
      return
    }
    if (url === '/api/v1/workspaces/default/projects/orca/pages') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          pages: [{ path: 'notes/auth.md', title: 'Auth', kind: 'notes' }]
        })
      )
      return
    }
    if (url.startsWith('/api/v1/search?')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          results: [
            {
              path: 'notes/auth.md',
              title: 'Auth',
              kind: 'notes',
              snippet: 'Bearer token auto-detection',
              score: 1
            }
          ]
        })
      )
      return
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' })
    res.end('not found\n')
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  activeServers.push(server)
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind local test server')
  }
  return { serverUrl: `http://127.0.0.1:${address.port}`, seenAuthHeaders }
}

afterEach(async () => {
  runProcessMock.mockReset()
  runProcessMock.mockImplementation(async () => ({
    code: 0,
    stdout: 'ai-memory 3.7.3\n',
    stderr: '',
    timedOut: false
  }))
  while (activeServers.length > 0) {
    const server = activeServers.pop()
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

describe('detectAkitaAuthToken', () => {
  it('reads relative bearer_token_file from [auth] in config.toml and trims CR/LF/whitespace', async () => {
    const dataDir = await createTempDir()
    await mkdir(path.join(dataDir, 'auth-tokens'), { recursive: true })
    await writeFile(path.join(dataDir, 'auth-tokens', 'default'), '  root-rel-token  \r\n', 'utf8')
    await writeFile(
      path.join(dataDir, 'config.toml'),
      '[auth]\nbearer_token_file = "auth-tokens/default"\n',
      'utf8'
    )

    expect(await detectAkitaAuthToken(dataDir)).toBe('root-rel-token')
  })

  it('reads absolute bearer_token_file from [auth] in config.toml as-is', async () => {
    const dataDir = await createTempDir()
    const externalDir = await createTempDir()
    const absTokenPath = path.join(externalDir, 'custom-root.tok')
    await writeFile(absTokenPath, 'abs-file-token\n', 'utf8')
    await writeFile(
      path.join(dataDir, 'config.toml'),
      `[auth]\nbearer_token_file = ${JSON.stringify(absTokenPath)}\n`,
      'utf8'
    )

    expect(await detectAkitaAuthToken(dataDir)).toBe('abs-file-token')
  })

  it('reads inline bearer_token from [auth] in config.toml', async () => {
    const dataDir = await createTempDir()
    await writeFile(
      path.join(dataDir, 'config.toml'),
      '[auth]\nbearer_token = "  inline-secret-token  "\n',
      'utf8'
    )

    expect(await detectAkitaAuthToken(dataDir)).toBe('inline-secret-token')
  })

  it('keeps config.toml authoritative when bearer_token_file points to a missing custom file', async () => {
    const dataDir = await createTempDir()
    await mkdir(path.join(dataDir, 'auth-tokens'), { recursive: true })
    await writeFile(
      path.join(dataDir, 'auth-tokens', 'default'),
      'fallback-default-token\n',
      'utf8'
    )
    await writeFile(path.join(dataDir, 'auth-token'), 'fallback-legacy-token\n', 'utf8')
    await writeFile(
      path.join(dataDir, 'config.toml'),
      '[auth]\nbearer_token_file = "custom/missing-token"\n',
      'utf8'
    )

    expect(await detectAkitaAuthToken(dataDir)).toBeUndefined()
  })

  it('falls back to auth-tokens/default then auth-token when config.toml does not specify one', async () => {
    const dataDir = await createTempDir()
    await writeFile(path.join(dataDir, 'config.toml'), '[auth]\nsecure_cookie = false\n', 'utf8')
    await writeFile(path.join(dataDir, 'auth-token'), 'legacy-token\r\n', 'utf8')

    expect(await detectAkitaAuthToken(dataDir)).toBe('legacy-token')

    await mkdir(path.join(dataDir, 'auth-tokens'), { recursive: true })
    await writeFile(path.join(dataDir, 'auth-tokens', 'default'), 'default-token\n', 'utf8')

    expect(await detectAkitaAuthToken(dataDir)).toBe('default-token')
  })

  it('handles missing, malformed, directory, and unreadable files safely without throwing', async () => {
    const missingDir = path.join(await createTempDir(), 'does-not-exist')
    expect(await detectAkitaAuthToken(missingDir)).toBeUndefined()

    const malformedDir = await createTempDir()
    await writeFile(path.join(malformedDir, 'config.toml'), '[auth\nnot valid toml ===', 'utf8')
    await mkdir(path.join(malformedDir, 'auth-token'), { recursive: true })
    expect(await detectAkitaAuthToken(malformedDir)).toBeUndefined()

    if (
      process.platform !== 'win32' &&
      typeof process.getuid === 'function' &&
      process.getuid() !== 0
    ) {
      const unreadableDir = await createTempDir()
      const tokenPath = path.join(unreadableDir, 'secret.tok')
      await writeFile(tokenPath, 'cant-read-me\n', 'utf8')
      await chmod(tokenPath, 0o000)
      await writeFile(
        path.join(unreadableDir, 'config.toml'),
        '[auth]\nbearer_token_file = "secret.tok"\n',
        'utf8'
      )
      try {
        expect(await detectAkitaAuthToken(unreadableDir)).toBeUndefined()
      } finally {
        await chmod(tokenPath, 0o600)
      }
    }
  })
})

describe('resolveAkitaAuthToken', () => {
  it('prefers explicit configured token over auto-detected local token', async () => {
    const dataDir = await createTempDir()
    await writeFile(path.join(dataDir, 'auth-token'), 'local-file-token\n', 'utf8')

    const resolved = await resolveAkitaAuthToken({
      serverUrl: 'http://127.0.0.1:49374',
      dataDir,
      binaryPath: 'ai-memory',
      authToken: '  explicit-override-token  ',
      defaultWorkspace: 'default'
    })

    expect(resolved).toEqual({
      token: 'explicit-override-token',
      source: 'configured'
    })
  })

  it('does not attach local dataDir token to unrelated remote server URLs, but allows config.toml server_url', async () => {
    const dataDir = await createTempDir()
    await writeFile(path.join(dataDir, 'auth-token'), 'local-secret\n', 'utf8')
    await writeFile(
      path.join(dataDir, 'config.toml'),
      'server_url = "http://memory.internal:49374"\n',
      'utf8'
    )

    const unrelated = await resolveAkitaAuthToken({
      serverUrl: 'https://remote.example.com',
      dataDir,
      binaryPath: 'ai-memory',
      defaultWorkspace: 'default'
    })
    expect(unrelated).toEqual({ source: 'none' })

    const spoofedLoopback = await resolveAkitaAuthToken({
      serverUrl: 'http://127.evil.example.com:49374',
      dataDir,
      binaryPath: 'ai-memory',
      defaultWorkspace: 'default'
    })
    expect(spoofedLoopback).toEqual({ source: 'none' })

    const configuredLan = await resolveAkitaAuthToken({
      serverUrl: 'http://memory.internal:49374',
      dataDir,
      binaryPath: 'ai-memory',
      defaultWorkspace: 'default'
    })
    expect(configuredLan).toEqual({ token: 'local-secret', source: 'auto-detected' })
  })
})

describe('AkitaAiMemoryProvider and AiMemoryService bearer auth integration', () => {
  it('sends auto-detected bearer token for status, projects, pages, and search and lets explicit token override', async () => {
    const localToken = 'akita-auto-token-373'
    const { serverUrl, seenAuthHeaders } = await startAuthEnforcingServer(localToken)
    const dataDir = await createTempDir()
    await mkdir(path.join(dataDir, 'auth-tokens'), { recursive: true })
    await writeFile(path.join(dataDir, 'auth-tokens', 'default'), `${localToken}\n`, 'utf8')
    await writeFile(
      path.join(dataDir, 'config.toml'),
      '[auth]\nbearer_token_file = "auth-tokens/default"\n',
      'utf8'
    )

    const provider = new AkitaAiMemoryProvider()
    const config: AiMemoryProviderConfig = {
      serverUrl,
      dataDir,
      binaryPath: 'ai-memory',
      defaultWorkspace: 'default'
    }

    const status = await provider.getStatus(config)
    expect(status.running).toBe(true)
    expect(status.installed).toBe(true)
    expect(status.authSource).toBe('auto-detected')
    expect(status.projectCount).toBe(1)
    expect(status.pageCount).toBe(3)
    expect(status.error).toBeUndefined()

    const projects = await provider.listProjects(config)
    expect(projects.map((p) => p.project)).toEqual(['orca'])

    const pages = await provider.listPages(config, 'default', 'orca')
    expect(pages.map((p) => p.path)).toEqual(['notes/auth.md'])

    const results = await provider.search(config, 'default', 'orca', 'bearer')
    expect(results[0]?.path).toBe('notes/auth.md')
    expect(seenAuthHeaders.every((header) => header === `Bearer ${localToken}`)).toBe(true)

    // Explicit wrong token overrides auto-detection and surfaces trimmed error without trailing whitespace.
    const badStatus = await provider.getStatus({ ...config, authToken: 'wrong-explicit-token' })
    expect(badStatus.running).toBe(false)
    expect(badStatus.authSource).toBe('configured')
    expect(badStatus.error).toBe(`Server unreachable at ${serverUrl} (auth required)`)
    expect(seenAuthHeaders.at(-1)).toBe('Bearer wrong-explicit-token')
  })

  it('enables working auth immediately after runSetup without persisting raw local token to config', async () => {
    const generatedToken = 'setup-generated-root-token'
    const { serverUrl } = await startAuthEnforcingServer(generatedToken)
    const userDataDir = await createTempDir()
    const dataDir = await createTempDir()

    runProcessMock.mockImplementation(async (spec) => {
      if (spec.args[0] === 'setup') {
        await mkdir(path.join(dataDir, 'auth-tokens'), { recursive: true })
        await writeFile(
          path.join(dataDir, 'auth-tokens', 'default'),
          `${generatedToken}\r\n`,
          'utf8'
        )
        await writeFile(
          path.join(dataDir, 'config.toml'),
          `server_url = ${JSON.stringify(serverUrl)}\n[auth]\nbearer_token_file = "auth-tokens/default"\n`,
          'utf8'
        )
        return { code: 0, stdout: 'setup complete\n', stderr: '', timedOut: false }
      }
      return { code: 0, stdout: 'ai-memory 3.7.3\n', stderr: '', timedOut: false }
    })

    const service = new AiMemoryService(userDataDir, () => [])
    await service.updateConfig({
      providerId: 'akita-ai-memory',
      providerConfig: { dataDir, serverUrl: 'http://127.0.0.1:49374', binaryPath: 'ai-memory' }
    })

    const setupResult = await service.runSetup('setup')
    expect(setupResult.ok).toBe(true)
    expect(setupResult.snapshot.status.running).toBe(true)
    expect(setupResult.snapshot.status.authSource).toBe('auto-detected')
    expect(setupResult.snapshot.projects.map((p) => p.project)).toEqual(['orca'])

    const diskConfig = await readFile(path.join(userDataDir, 'ai-memory-config.json'), 'utf8')
    expect(diskConfig).not.toContain(generatedToken)
    expect(diskConfig).not.toContain('sealedAuthToken')

    // Saving an explicit wrong token overrides auto-detection; clearing it restores auto-detection cleanly.
    const withExplicit = await service.updateConfig({
      providerId: 'akita-ai-memory',
      providerConfig: { authToken: 'bad-manual-token' }
    })
    expect(withExplicit.status.running).toBe(false)
    expect(withExplicit.status.authSource).toBe('configured')

    const cleared = await service.updateConfig({
      providerId: 'akita-ai-memory',
      providerConfig: { authToken: '' }
    })
    expect(cleared.status.running).toBe(true)
    expect(cleared.status.authSource).toBe('auto-detected')
    expect(cleared.config.providers['akita-ai-memory']?.authToken).toBeUndefined()
  })
})
