import type { AiMemoryProviderConfig } from '../../../shared/ai-memory/ai-memory-types'
import { resolveAkitaAuthToken } from './akita-ai-memory-auth'
import { normalizeServerUrl } from './akita-ai-memory-cli'

export { normalizeServerUrl }

const DEFAULT_TIMEOUT_MS = 15_000

export type AkitaHttpResult<T = unknown> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: string }

export async function akitaHttpRequest(
  config: AiMemoryProviderConfig,
  endpointPath: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
    body?: unknown
    timeoutMs?: number
    resolvedAuthToken?: string
  } = {}
): Promise<AkitaHttpResult<unknown>> {
  const baseUrl = normalizeServerUrl(config.serverUrl)
  const url = `${baseUrl}${endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`}`
  const authToken =
    'resolvedAuthToken' in options
      ? options.resolvedAuthToken?.trim()
      : (await resolveAkitaAuthToken(config)).token

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)

  const headers: Record<string, string> = {
    Accept: 'application/json'
  }
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`
  }
  let serializedBody: string | undefined
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    serializedBody = JSON.stringify(options.body)
  }

  try {
    const response = await fetch(url, {
      method: options.method ?? 'GET',
      headers,
      body: serializedBody,
      signal: controller.signal
    })
    const text = await response.text()
    const trimmedText = text.trim()
    if (!response.ok) {
      let message = `HTTP ${response.status}`
      if (trimmedText) {
        try {
          const parsed: unknown = JSON.parse(trimmedText)
          const parsedMessage = isRecord(parsed)
            ? readString(parsed, 'error', 'message')?.trim()
            : undefined
          message = parsedMessage || trimmedText.slice(0, 240)
        } catch {
          message = trimmedText.slice(0, 240)
        }
      }
      return { ok: false, status: response.status, error: message }
    }
    if (!text) {
      return { ok: true, status: response.status, data: undefined }
    }
    try {
      const data: unknown = JSON.parse(text)
      return { ok: true, status: response.status, data }
    } catch {
      return { ok: true, status: response.status, data: text }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, status: 0, error: message }
  } finally {
    clearTimeout(timeout)
  }
}

export function encodePagePath(pagePath: string): string {
  return pagePath
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readString(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'string' && value.length > 0) {
      return value
    }
  }
  return undefined
}

export function readNumber(obj: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value
    }
  }
  return undefined
}

export function readBoolean(obj: Record<string, unknown>, ...keys: string[]): boolean | undefined {
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'boolean') {
      return value
    }
  }
  return undefined
}
