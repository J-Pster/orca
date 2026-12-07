import { ipcMain } from 'electron'
import { decideAgentSecretUse } from '../../agent-secrets/agent-secret-approval'
import { setCliVaultAgentHostLoader } from '../../cli-vault/cli-vault-agent-host'
import { setAgentPeerApprovalDecider } from '../../runtime/agent-conversations/agent-peer-approval'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'

export const CLI_VAULT_IPC_CHANNELS = [
  'cliVault:getStatus',
  'cliVault:getShieldStatus',
  'cliVault:setShieldEnabled',
  'cliVault:pickDotenvFile',
  'cliVault:list',
  'cliVault:importFromHost',
  'cliVault:signIn',
  'cliVault:update',
  'cliVault:resyncFromHost',
  'cliVault:delete',
  'cliVault:listAudit',
  'cliVault:getGlobalSecrets',
  'cliVault:saveGlobalEnvVars',
  'cliVault:saveGlobalSecretDeclarations',
  'cliVault:setGlobalSecretBinding',
  'cliVault:deleteGlobalSecretBinding'
] as const

async function loadLiveCliVaultHost() {
  const [
    { probeAgentSecretSandbox },
    { apiKeysDirectory },
    { getBrowserPasswordVaultProfileDirectory },
    { cliVaultDirectory },
    { defaultCliVaultRunnerDeps, listCliProfilesForAgent, runCliProfileForAgent },
    { listProjectSecretsForAgent, runWithProjectSecretsForAgent }
  ] = await Promise.all([
    import('../../../shared/agent-secrets/agent-secret-sandbox'),
    import('../../api-keys/api-key-store'),
    import('../../browser-passwords/browser-password-vault-directory'),
    import('../../cli-vault/cli-vault-store'),
    import('../../cli-vault/cli-vault-runner'),
    import('../../cli-vault/project-secrets-agent-runner')
  ])
  const vaultDirs = (): string[] => {
    const dirs: string[] = []
    try {
      dirs.push(cliVaultDirectory(), apiKeysDirectory())
      const profileDir = getBrowserPasswordVaultProfileDirectory()
      if (profileDir) {
        dirs.push(profileDir)
      }
    } catch {
      // Ignore before app userData is ready.
    }
    return dirs
  }
  return {
    listProfiles: (caller: Parameters<typeof listCliProfilesForAgent>[1]) =>
      listCliProfilesForAgent(defaultCliVaultRunnerDeps(), caller),
    runProfile: (
      caller: Parameters<typeof runCliProfileForAgent>[1],
      input: Parameters<typeof runCliProfileForAgent>[2]
    ) => runCliProfileForAgent(defaultCliVaultRunnerDeps(), caller, input),
    shieldStatus: () => probeAgentSecretSandbox(vaultDirs()),
    listProjectSecrets: listProjectSecretsForAgent,
    runProjectSecrets: runWithProjectSecretsForAgent
  }
}

/** Settings > CLI vault. Handlers load lazily on first invoke and install the desktop vault host. */
export function registerLazyCliVaultHandlers(): void {
  setCliVaultAgentHostLoader(loadLiveCliVaultHost)
  setAgentPeerApprovalDecider(decideAgentSecretUse)
  void import('../../cli-vault/agent-secret-shield-runtime')
    .then(({ refreshAgentSecretShieldRuntime }) => refreshAgentSecretShieldRuntime())
    .catch(() => {})
  for (const channel of CLI_VAULT_IPC_CHANNELS) {
    ipcMain.removeHandler(channel)
  }
  registerLazyIpcHandleGroup(CLI_VAULT_IPC_CHANNELS, async (ipc) => {
    const [{ registerCliVaultIpcHandlers }, { registerGlobalSecretsIpcHandlers }] =
      await Promise.all([
        import('./cli-vault-ipc-handlers'),
        import('./global-secrets-ipc-handlers')
      ])
    registerCliVaultIpcHandlers(ipc)
    registerGlobalSecretsIpcHandlers(ipc)
  })
}
