import { ipcRenderer } from 'electron'
import type { CliVaultApi } from './cli-vault-api'

export const cliVaultApi: CliVaultApi = {
  getStatus: () => ipcRenderer.invoke('cliVault:getStatus'),
  getShieldStatus: () => ipcRenderer.invoke('cliVault:getShieldStatus'),
  list: () => ipcRenderer.invoke('cliVault:list'),
  importFromHost: (args) => ipcRenderer.invoke('cliVault:importFromHost', args),
  signIn: (args) => ipcRenderer.invoke('cliVault:signIn', args),
  update: (args) => ipcRenderer.invoke('cliVault:update', args),
  delete: (args) => ipcRenderer.invoke('cliVault:delete', args),
  listAudit: (args) => ipcRenderer.invoke('cliVault:listAudit', args)
}
