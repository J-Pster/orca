import type {
  BrowserPasswordAgentAccess,
  BrowserPasswordAgentAuditCaller
} from '../browser/passwords/browser-password-agent-access'
import type { ApiKeyDayUsage } from '../api-keys/api-key-use-limits'

export const CLI_VAULT_PROVIDERS = ['aws', 'gh', 'gcloud', 'sentry', 'twilio', 'stripe'] as const
export type CliVaultProviderId = (typeof CLI_VAULT_PROVIDERS)[number]

export type CliVaultAccessMode = 'never' | 'ask' | 'allow-readonly'

export const CLI_VAULT_NAME_MAX = 64
export const CLI_VAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024
export const CLI_VAULT_DEFAULT_TIMEOUT_MS = 60_000
export const CLI_VAULT_MAX_TIMEOUT_MS = 300_000
export const CLI_VAULT_RPC_TIMEOUT_MS = 360_000
export const CLI_VAULT_MAX_BUNDLE_FILES = 64
export const CLI_VAULT_MAX_FILE_BYTES = 2 * 1024 * 1024
export const CLI_VAULT_MAX_TOTAL_BYTES = 8 * 1024 * 1024
export const CLI_VAULT_DEFAULT_DAILY_LIMIT = 200

export type CliVaultEntry = {
  id: string
  name: string
  provider: CliVaultProviderId
  accountLabel: string
  /** Optional default CLI flags prepended safely (e.g. `['--profile', 'BidChexProduction']`). */
  defaultArgs: string[]
  /** Access rule for agents: `never`, `ask` (default), or `allow-readonly` (reads auto-allowed, writes ask). */
  accessMode: CliVaultAccessMode
  /** Optional verified-bot allowlist matching API keys & browser passwords. */
  botAccess?: BrowserPasswordAgentAccess
  dailyLimit: number | null
  usage: ApiKeyDayUsage | null
  /** Relative file names stored sealed inside this profile's vault bundle (never contents). */
  fileNames: string[]
  createdAt: number
  updatedAt: number
  lastUsedAt: number | null
}

/** Safe agent-facing view: metadata and policy only, never paths, tokens, or file contents. */
export type CliVaultAgentView = {
  name: string
  provider: CliVaultProviderId
  accountLabel: string
  accessMode: CliVaultAccessMode
  dailyLimit: number | null
  usedToday: number
}

export type CliVaultStatus = { available: true } | { available: false; reason: string }

export type CliVaultStoreFailure =
  | { ok: false; reason: 'not-found' }
  | { ok: false; reason: 'duplicate'; message: string }
  | { ok: false; reason: 'invalid'; message: string }
  | { ok: false; reason: 'unavailable'; message: string }

export type CliVaultStoreResult<T> = { ok: true; value: T } | CliVaultStoreFailure

export type CliVaultSaveResult = { ok: true; entry: CliVaultEntry } | CliVaultStoreFailure

export type CliVaultImportInput = {
  name: string
  provider: CliVaultProviderId
  accountLabel?: string
  defaultArgs?: string[]
  accessMode?: CliVaultAccessMode
  dailyLimit?: number | null
  /** When true, securely deletes the plaintext source files from the user's home after sealing. */
  removeSourceAfterImport?: boolean
}

export type CliVaultUpdateInput = {
  id: string
  name: string
  accountLabel?: string
  defaultArgs?: string[]
  accessMode: CliVaultAccessMode
  botAccess?: BrowserPasswordAgentAccess
  dailyLimit: number | null
}

export type CliVaultListResult =
  | { status: 'ok'; profiles: CliVaultAgentView[] }
  | { status: 'denied' | 'failed'; detail: string }

export type CliVaultRunFailureStatus =
  | 'denied'
  | 'blocked_secret_exfil'
  | 'no_profile'
  | 'daily_limit_reached'
  | 'invalid_request'
  | 'timeout'
  | 'too_large'
  | 'failed'

export type CliVaultRunResult =
  | {
      status: 'ok'
      exitCode: number
      stdout: string
      stderr: string
      truncated: boolean
      classification: 'readonly' | 'mutating'
    }
  | {
      status: CliVaultRunFailureStatus
      detail: string
    }

export type CliVaultAuditApproval =
  | 'none'
  | 'readonly-rule'
  | 'allow-rule'
  | 'touch-id'
  | 'dialog'
  | 'e2e'
  | 'declined'

export type CliVaultAuditRecord = {
  at: number
  entryId: string | null
  profileName: string
  provider: CliVaultProviderId | 'unknown'
  caller: BrowserPasswordAgentAuditCaller
  action: 'cli-run' | 'cli-import' | 'cli-signin'
  classification?: 'readonly' | 'mutating' | 'denied'
  /** Command summary with sensitive flags omitted (subcommand path only). */
  commandSummary?: string
  approval: CliVaultAuditApproval
  useId?: string
  result: string
}

export function isCliVaultProviderId(value: unknown): value is CliVaultProviderId {
  return typeof value === 'string' && CLI_VAULT_PROVIDERS.some((provider) => provider === value)
}

export function isCliVaultAccessMode(value: unknown): value is CliVaultAccessMode {
  return value === 'never' || value === 'ask' || value === 'allow-readonly'
}

export function validateCliVaultProfileName(name: string): string | null {
  const trimmed = name.trim()
  if (trimmed.length === 0) {
    return 'Profile name is required.'
  }
  if (trimmed.length > CLI_VAULT_NAME_MAX) {
    return `Profile name must be at most ${CLI_VAULT_NAME_MAX} characters.`
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(trimmed)) {
    return 'Profile name may only contain letters, digits, dots, hyphens, and underscores.'
  }
  return null
}
