import type {
  CliVaultAuditRecord,
  CliVaultEntry,
  CliVaultImportInput,
  CliVaultProviderId,
  CliVaultSaveResult,
  CliVaultStatus,
  CliVaultStoreResult,
  CliVaultUpdateInput
} from '../../../shared/cli-vault/cli-vault-types'
import type { AgentSecretSandboxStatus } from '../../../shared/agent-secrets/agent-secret-sandbox'

export type CliVaultApi = {
  getStatus: () => Promise<CliVaultStatus>
  getShieldStatus: () => Promise<AgentSecretSandboxStatus>
  list: () => Promise<CliVaultStoreResult<CliVaultEntry[]>>
  importFromHost: (args: CliVaultImportInput) => Promise<CliVaultSaveResult>
  signIn: (args: {
    name: string
    provider: CliVaultProviderId
    accountLabel?: string
    defaultArgs?: string[]
    accessMode?: CliVaultEntry['accessMode']
  }) => Promise<CliVaultSaveResult>
  update: (args: CliVaultUpdateInput) => Promise<CliVaultSaveResult>
  delete: (args: { id: string }) => Promise<CliVaultStoreResult<true>>
  listAudit: (args: { entryId?: string }) => Promise<CliVaultAuditRecord[] | null>
}
