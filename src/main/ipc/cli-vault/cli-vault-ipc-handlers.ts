import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  isCliVaultAccessMode,
  isCliVaultProviderId,
  type CliVaultAuditRecord,
  type CliVaultEntry,
  type CliVaultSaveResult,
  type CliVaultStatus,
  type CliVaultStoreResult
} from '../../../shared/cli-vault/cli-vault-types'
import {
  probeAgentSecretSandbox,
  type AgentSecretSandboxStatus
} from '../../../shared/agent-secrets/agent-secret-sandbox'
import { apiKeysDirectory } from '../../api-keys/api-key-store'
import { getBrowserPasswordVaultProfileDirectory } from '../../browser-passwords/browser-password-vault-directory'
import { confirmBrowserPasswordOwner } from '../../browser-passwords/browser-password-reauth'
import { cliVaultAuditLog } from '../../cli-vault/cli-vault-audit-log'
import { defaultCliVaultRunnerDeps } from '../../cli-vault/cli-vault-runner'
import { importHostCliProfile, signInCliProfile } from '../../cli-vault/cli-vault-enroll'
import { cliVaultDirectory, cliVaultStore } from '../../cli-vault/cli-vault-store'
import { isTrustedBrowserRenderer } from '../browser/browser-renderer-trust'

const UNTRUSTED = {
  ok: false,
  reason: 'unavailable',
  message: 'Not available here.'
} as const

function asRecord(raw: unknown): Record<string, unknown> {
  return typeof raw === 'object' && raw !== null ? { ...raw } : {}
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  return value.filter((item): item is string => typeof item === 'string')
}

function handle<T>(
  ipc: IpcHandleRegistrar,
  channel: string,
  handler: (raw: Record<string, unknown>) => T | Promise<T>,
  untrusted: T
): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler(channel)
  }
  ipc.handle(channel, (event: IpcMainInvokeEvent, raw: unknown) => {
    if (!isTrustedBrowserRenderer(event.sender)) {
      return untrusted
    }
    return handler(asRecord(raw))
  })
}

function vaultDirs(): string[] {
  const dirs: string[] = []
  try {
    dirs.push(cliVaultDirectory())
    dirs.push(apiKeysDirectory())
    const profileDir = getBrowserPasswordVaultProfileDirectory()
    if (profileDir) {
      dirs.push(profileDir)
    }
  } catch {
    // Ignore when app path isn't ready.
  }
  return dirs
}

export function registerCliVaultIpcHandlers(ipc: IpcHandleRegistrar): void {
  handle<CliVaultStatus>(ipc, 'cliVault:getStatus', () => cliVaultStore().status(), {
    available: false,
    reason: 'Not available here.'
  })

  handle<AgentSecretSandboxStatus>(
    ipc,
    'cliVault:getShieldStatus',
    () => probeAgentSecretSandbox(vaultDirs()),
    {
      available: false,
      backend: 'none',
      platform: process.platform,
      pidIsolation: false,
      hiddenPaths: [],
      detail: 'Not available here.'
    }
  )

  handle<CliVaultStoreResult<CliVaultEntry[]>>(
    ipc,
    'cliVault:list',
    () => cliVaultStore().list(),
    UNTRUSTED
  )

  handle<CliVaultSaveResult>(
    ipc,
    'cliVault:importFromHost',
    async (raw) => {
      if (!isCliVaultProviderId(raw.provider)) {
        return { ok: false, reason: 'invalid', message: 'Unsupported CLI provider.' }
      }
      const owner = await confirmBrowserPasswordOwner(
        `import ${raw.provider.toUpperCase()} CLI credentials into Orca vault`
      )
      if (!owner) {
        return { ok: false, reason: 'unavailable', message: 'Could not confirm it is you.' }
      }
      return importHostCliProfile(defaultCliVaultRunnerDeps(), {
        name: asString(raw.name),
        provider: raw.provider,
        accountLabel: asString(raw.accountLabel) || undefined,
        defaultArgs: asStringArray(raw.defaultArgs),
        accessMode: isCliVaultAccessMode(raw.accessMode) ? raw.accessMode : 'allow-readonly',
        dailyLimit:
          typeof raw.dailyLimit === 'number' || raw.dailyLimit === null
            ? raw.dailyLimit
            : undefined,
        removeSourceAfterImport: raw.removeSourceAfterImport === true
      })
    },
    UNTRUSTED
  )

  handle<CliVaultSaveResult>(
    ipc,
    'cliVault:signIn',
    async (raw) => {
      if (!isCliVaultProviderId(raw.provider)) {
        return { ok: false, reason: 'invalid', message: 'Unsupported CLI provider.' }
      }
      const owner = await confirmBrowserPasswordOwner(
        `sign in to ${raw.provider.toUpperCase()} CLI inside Orca vault`
      )
      if (!owner) {
        return { ok: false, reason: 'unavailable', message: 'Could not confirm it is you.' }
      }
      return signInCliProfile(defaultCliVaultRunnerDeps(), {
        name: asString(raw.name),
        provider: raw.provider,
        accountLabel: asString(raw.accountLabel) || undefined,
        defaultArgs: asStringArray(raw.defaultArgs),
        accessMode: isCliVaultAccessMode(raw.accessMode) ? raw.accessMode : 'allow-readonly'
      })
    },
    UNTRUSTED
  )

  handle<CliVaultSaveResult>(
    ipc,
    'cliVault:update',
    async (raw) => {
      if (!isCliVaultAccessMode(raw.accessMode)) {
        return { ok: false, reason: 'invalid', message: 'Invalid access mode.' }
      }
      const owner = await confirmBrowserPasswordOwner('update CLI vault access rules')
      if (!owner) {
        return { ok: false, reason: 'unavailable', message: 'Could not confirm it is you.' }
      }
      return cliVaultStore().update({
        id: asString(raw.id),
        name: asString(raw.name),
        accountLabel: asString(raw.accountLabel) || undefined,
        defaultArgs: asStringArray(raw.defaultArgs),
        accessMode: raw.accessMode,
        dailyLimit:
          typeof raw.dailyLimit === 'number' || raw.dailyLimit === null ? raw.dailyLimit : 200
      })
    },
    UNTRUSTED
  )

  handle<CliVaultStoreResult<true>>(
    ipc,
    'cliVault:delete',
    async (raw) => {
      const owner = await confirmBrowserPasswordOwner('delete vaulted CLI credentials')
      if (!owner) {
        return { ok: false, reason: 'unavailable', message: 'Could not confirm it is you.' }
      }
      return cliVaultStore().delete(asString(raw.id))
    },
    UNTRUSTED
  )

  handle<CliVaultAuditRecord[] | null>(
    ipc,
    'cliVault:listAudit',
    async (raw) => {
      const entryId = asString(raw.entryId)
      return cliVaultAuditLog().read(entryId ? { entryId } : {})
    },
    null
  )
}
