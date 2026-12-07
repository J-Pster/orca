import { useCallback, useEffect, useState } from 'react'
import { KeyRound, ShieldAlert, ShieldCheck, Terminal } from 'lucide-react'
import { toast } from 'sonner'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentSecretSandboxStatus } from '../../../../../shared/agent-secrets/agent-secret-sandbox'
import { SettingsBadge } from '../form-controls/SettingsFormControls'
import { ApiKeysPane } from '../api-keys/ApiKeysPane'
import { CliVaultPane } from '../cli-vault/CliVaultPane'
import { SecretsEnvironmentManager } from './SecretsEnvironmentManager'

export function SecretsVaultPane(): React.JSX.Element {
  const t = useTranslate()
  const [shield, setShield] = useState<AgentSecretSandboxStatus | null>(null)
  const [togglingShield, setTogglingShield] = useState(false)

  const reloadShield = useCallback(async () => {
    if (!window.api?.cliVault?.getShieldStatus) {
      return
    }
    const status = await window.api.cliVault.getShieldStatus()
    setShield(status)
  }, [])

  useEffect(() => {
    void reloadShield()
  }, [reloadShield])

  const handleToggleShield = async (nextEnabled: boolean): Promise<void> => {
    if (!window.api?.cliVault?.setShieldEnabled || togglingShield) {
      return
    }
    setTogglingShield(true)
    try {
      const updated = await window.api.cliVault.setShieldEnabled({ enabled: nextEnabled })
      setShield(updated)
      toast.success(
        updated.enabled
          ? t(
              'settings.secretsVault.shieldEnabledToast',
              'Agent Secret Shield enabled for new agent sessions.'
            )
          : t('settings.secretsVault.shieldDisabledToast', 'Agent Secret Shield disabled.')
      )
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setTogglingShield(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-md border border-border/60 bg-card/50 px-3.5 py-3">
        <div className="flex min-w-0 items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            {shield?.available ? (
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-status-success" />
            ) : (
              <ShieldAlert className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            )}
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium">
                  {t('settings.cliVault.shieldTitle', 'Agent secret shield')}
                </span>
                <SettingsBadge tone="muted">
                  {shield === null
                    ? t('settings.cliVault.checking', 'Checking')
                    : shield.available
                      ? shield.backend
                      : t('settings.cliVault.unavailableBadge', 'Unavailable')}
                </SettingsBadge>
                {shield?.enabled ? (
                  <SettingsBadge tone="accent">
                    {t('settings.secretsVault.shieldActiveBadge', 'Auto-shield on')}
                  </SettingsBadge>
                ) : null}
              </div>
              <p className="text-xs text-muted-foreground">
                {shield?.detail ??
                  t(
                    'settings.cliVault.shieldLoading',
                    'Checking OS sandbox capability for hiding credential files from agent shells.'
                  )}
              </p>
              <p className="text-2xs text-muted-foreground">
                {t(
                  'settings.secretsVault.shieldToggleHint',
                  'When enabled, new agent sessions launch inside the OS sandbox so ~/.aws, ~/.config/gh, ~/.ssh, etc. appear empty to AI agents while your own terminals keep normal access.'
                )}
              </p>
              <p className="text-2xs text-muted-foreground/85">
                {t(
                  'settings.secretsVault.shieldTradeoffs',
                  'Trade-offs when on: blocks sudo/setuid, SSH git/GPG signing (~/.ssh, ~/.gnupg), private ~/.npmrc auth, external process visibility (ps/kill), and nested sandboxes. When off, vaulted CLIs, API keys, and sealed secrets still stay encrypted in Orca with output scrubbing — only plaintext files left on disk remain readable.'
                )}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2 pt-0.5">
            <Switch
              checked={Boolean(shield?.enabled)}
              disabled={!shield?.available || togglingShield}
              onCheckedChange={(checked) => void handleToggleShield(checked)}
              aria-label={t(
                'settings.secretsVault.shieldToggleAria',
                'Run agents inside Secret Shield'
              )}
            />
          </div>
        </div>
      </div>

      <div className="space-y-2.5">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <Terminal className="size-4 text-muted-foreground" />
          {t('settings.secretsVault.cliVaultHeading', 'CLI Vault')}
        </div>
        <CliVaultPane hideShieldCard />
      </div>

      <div className="space-y-2.5 border-t border-border/60 pt-5">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <KeyRound className="size-4 text-muted-foreground" />
          {t('settings.apiKeys.title', 'API keys')}
        </div>
        <ApiKeysPane hideGlobalSecrets />
      </div>

      <SecretsEnvironmentManager />
    </div>
  )
}
