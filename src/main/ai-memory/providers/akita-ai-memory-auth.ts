import { readFile } from 'node:fs/promises'
import { isIPv4 } from 'node:net'
import path from 'node:path'
import { parse as parseToml } from 'smol-toml'
import type { AiMemoryProviderConfig } from '../../../shared/ai-memory/ai-memory-types'
import {
  detectAkitaServerUrl,
  getDefaultAkitaDataDir,
  normalizeServerUrl
} from './akita-ai-memory-cli'

export type AkitaAuthSource = 'configured' | 'auto-detected' | 'none'

export type ResolvedAkitaAuthToken = {
  token?: string
  source: AkitaAuthSource
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSingleLineToken(value: string): boolean {
  return value.length > 0 && !/[\r\n]/.test(value)
}

async function readTokenFile(tokenPath: string): Promise<string | undefined> {
  try {
    const raw = await readFile(tokenPath, 'utf8')
    const trimmed = raw.trim()
    return isSingleLineToken(trimmed) ? trimmed : undefined
  } catch {
    return undefined
  }
}

function isLoopbackServerUrl(rawUrl: string): boolean {
  try {
    const { hostname } = new URL(normalizeServerUrl(rawUrl))
    const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
    return (
      host === 'localhost' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      (isIPv4(host) && host.startsWith('127.'))
    )
  } catch {
    return false
  }
}

function sameServerOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return a === b
  }
}

export async function detectAkitaAuthToken(dataDir: string): Promise<string | undefined> {
  const trimmedDataDir = dataDir.trim()
  if (!trimmedDataDir) {
    return undefined
  }

  let hasExplicitAuthConfig = false
  const configTomlPath = path.join(trimmedDataDir, 'config.toml')
  try {
    const tomlText = await readFile(configTomlPath, 'utf8')
    const parsed = parseToml(tomlText)
    if (isRecord(parsed) && isRecord(parsed.auth)) {
      const auth = parsed.auth
      const tokenFile =
        typeof auth.bearer_token_file === 'string' && auth.bearer_token_file.trim()
          ? auth.bearer_token_file.trim()
          : undefined
      const inlineToken =
        typeof auth.bearer_token === 'string' && auth.bearer_token.trim()
          ? auth.bearer_token.trim()
          : undefined

      if (tokenFile !== undefined || inlineToken !== undefined) {
        hasExplicitAuthConfig = true
      }

      if (tokenFile) {
        const resolvedPath = path.isAbsolute(tokenFile)
          ? tokenFile
          : path.resolve(trimmedDataDir, tokenFile)
        const fileToken = await readTokenFile(resolvedPath)
        if (fileToken) {
          return fileToken
        }
      }

      if (inlineToken && isSingleLineToken(inlineToken)) {
        return inlineToken
      }
    }
  } catch {
    // Missing, unreadable, or malformed config.toml; fall through to standard local token files.
  }

  // Keep config.toml authoritative when it explicitly points to a custom token path/value.
  if (hasExplicitAuthConfig) {
    return undefined
  }

  const fallbackCandidates = [
    path.join(trimmedDataDir, 'auth-tokens', 'default'),
    path.join(trimmedDataDir, 'auth-token')
  ]
  for (const candidate of fallbackCandidates) {
    const token = await readTokenFile(candidate)
    if (token) {
      return token
    }
  }

  return undefined
}

export async function resolveAkitaAuthToken(
  config: AiMemoryProviderConfig
): Promise<ResolvedAkitaAuthToken> {
  const explicit = config.authToken?.trim()
  if (explicit) {
    return { token: explicit, source: 'configured' }
  }

  const dataDir = config.dataDir.trim() || getDefaultAkitaDataDir()
  const normalizedServerUrl = normalizeServerUrl(config.serverUrl)
  if (!isLoopbackServerUrl(normalizedServerUrl)) {
    const detectedServerUrl = await detectAkitaServerUrl(dataDir)
    if (!sameServerOrigin(normalizedServerUrl, detectedServerUrl)) {
      return { source: 'none' }
    }
  }

  const detected = await detectAkitaAuthToken(dataDir)
  if (detected) {
    return { token: detected, source: 'auto-detected' }
  }
  return { source: 'none' }
}
