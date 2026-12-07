import { useMemo, useRef, useState } from 'react'
import { FileUp, Loader2, ShieldCheck, Variable } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  isLikelySecretEnvKey,
  normalizeSecretPathScope
} from '../../../../../../shared/project/secrets/secret-scope-matching'
import { parseDotenvBlock } from './parse-dotenv-block'

export type DotenvImportClassification = 'sealed' | 'direct' | 'env' | 'skip'
export type DotenvImportTargetScope = 'project' | 'folder' | 'global'

export type DotenvImportBatch = {
  scope: DotenvImportTargetScope
  pathScope?: string
  secrets: { name: string; value: string; agentExposure: 'sealed' | 'direct' }[]
  envVars: Record<string, string>
}

type ImportDotenvSecretsDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  allowProjectScopes: boolean
  folderSuggestions?: readonly string[]
  onImport: (batch: DotenvImportBatch) => Promise<void>
}

function isClassification(value: string): value is DotenvImportClassification {
  return value === 'sealed' || value === 'direct' || value === 'env' || value === 'skip'
}

function isTargetScope(value: string): value is DotenvImportTargetScope {
  return value === 'project' || value === 'folder' || value === 'global'
}

const EMPTY_SUGGESTIONS: readonly string[] = []

export function ImportDotenvSecretsDialog({
  open,
  onOpenChange,
  allowProjectScopes,
  folderSuggestions = EMPTY_SUGGESTIONS,
  onImport
}: ImportDotenvSecretsDialogProps): React.JSX.Element {
  const t = useTranslate()
  const fileRef = useRef<HTMLInputElement>(null)
  const [rawText, setRawText] = useState('')
  const [scope, setScope] = useState<DotenvImportTargetScope>(
    allowProjectScopes ? 'project' : 'global'
  )
  const [folderPath, setFolderPath] = useState(folderSuggestions[0] ?? '')
  const [overrides, setOverrides] = useState<Record<string, DotenvImportClassification>>({})
  const [busy, setBusy] = useState(false)

  const parsed = useMemo(() => parseDotenvBlock(rawText), [rawText])

  const rows = useMemo(
    () =>
      parsed.entries.map(([key, value]) => {
        const mode: DotenvImportClassification =
          overrides[key] ?? (isLikelySecretEnvKey(key) ? 'sealed' : 'env')
        return { key, value, mode }
      }),
    [parsed.entries, overrides]
  )

  const sealedCount = rows.filter((r) => r.mode === 'sealed').length
  const directCount = rows.filter((r) => r.mode === 'direct').length
  const envCount = rows.filter((r) => r.mode === 'env').length
  const activeCount = sealedCount + directCount + envCount

  const applyAllMode = (mode: DotenvImportClassification | 'auto'): void => {
    if (mode === 'auto') {
      setOverrides({})
      return
    }
    const next: Record<string, DotenvImportClassification> = {}
    for (const [key] of parsed.entries) {
      next[key] = mode
    }
    setOverrides(next)
  }

  const handleSubmit = async (): Promise<void> => {
    const normalizedFolder = scope === 'folder' ? normalizeSecretPathScope(folderPath) : undefined
    if (scope === 'folder' && !normalizedFolder) {
      toast.error(
        t(
          'settings.project.secrets.invalidFolderScope',
          'Enter a valid relative folder path (e.g. bidchex-backend).'
        )
      )
      return
    }
    const secrets: DotenvImportBatch['secrets'] = []
    const envVars: Record<string, string> = {}
    for (const row of rows) {
      if (row.mode === 'sealed' || row.mode === 'direct') {
        secrets.push({ name: row.key, value: row.value, agentExposure: row.mode })
      } else if (row.mode === 'env') {
        envVars[row.key] = row.value
      }
    }
    if (secrets.length === 0 && Object.keys(envVars).length === 0) {
      return
    }
    setBusy(true)
    try {
      await onImport({ scope, pathScope: normalizedFolder, secrets, envVars })
      setRawText('')
      setOverrides({})
      onOpenChange(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent surface="security" className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {t('settings.project.secrets.importDotenvTitle', 'Import .env into sealed secrets')}
          </DialogTitle>
        </DialogHeader>

        <div className="scrollbar-sleek max-h-[78vh] space-y-3 overflow-y-auto pr-1 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.project.secrets.importDotenvDesc',
                'Secret-like keys are encrypted in Orca vault and shielded from agents; plain config goes to env vars.'
              )}
            </p>
            <input
              ref={fileRef}
              type="file"
              accept=".env,.env.*,text/plain"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (!file) {
                  return
                }
                void file.text().then((text) => setRawText(text))
              }}
            />
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
            >
              <FileUp className="size-3.5" />
              {t('settings.project.secrets.chooseEnvFile', 'Load .env file')}
            </Button>
          </div>

          {allowProjectScopes ? (
            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">
                  {t('settings.project.secrets.scopeLabel', 'Target scope')}
                </label>
                <Select
                  value={scope}
                  disabled={busy}
                  onValueChange={(value) => {
                    if (isTargetScope(value)) {
                      setScope(value)
                    }
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="project">
                      {t('settings.project.secrets.scopeProject', 'Project-wide')}
                    </SelectItem>
                    <SelectItem value="folder">
                      {t('settings.project.secrets.scopeFolder', 'Specific folder / sub-repo')}
                    </SelectItem>
                    <SelectItem value="global">
                      {t('settings.project.secrets.scopeGlobal', 'Global (all projects)')}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {scope === 'folder' ? (
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">
                    {t('settings.project.secrets.folderPathLabel', 'Relative folder path')}
                  </label>
                  <Input
                    value={folderPath}
                    disabled={busy}
                    onChange={(e) => setFolderPath(e.target.value)}
                    placeholder={t(
                      'settings.project.secrets.folderPathPlaceholder',
                      'bidchex-backend'
                    )}
                  />
                </div>
              ) : null}
            </div>
          ) : null}

          {scope === 'folder' && folderSuggestions.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {folderSuggestions.map((suggestion) => (
                <Button
                  key={suggestion}
                  type="button"
                  size="xs"
                  variant={folderPath === suggestion ? 'secondary' : 'outline'}
                  onClick={() => setFolderPath(suggestion)}
                >
                  {suggestion}
                </Button>
              ))}
            </div>
          ) : null}

          <textarea
            value={rawText}
            disabled={busy}
            onChange={(e) => setRawText(e.target.value)}
            rows={5}
            placeholder={t(
              'settings.project.secrets.pasteDotenvPlaceholder',
              'Paste .env lines here (KEY=VALUE) or click "Load .env file" above…'
            )}
            className="scrollbar-sleek w-full rounded-md border border-border/60 bg-background px-3 py-2 font-mono text-xs text-foreground outline-none focus:border-ring"
          />

          {rows.length > 0 ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-muted-foreground">
                  {t(
                    'settings.project.secrets.importSummary',
                    '{{sealed}} sealed · {{direct}} direct · {{env}} plain env',
                    { sealed: sealedCount, direct: directCount, env: envCount }
                  )}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => applyAllMode('auto')}
                  >
                    {t('settings.project.secrets.bulkAuto', 'Auto')}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => applyAllMode('sealed')}
                  >
                    {t('settings.project.secrets.bulkAllSealed', 'All sealed')}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => applyAllMode('env')}
                  >
                    {t('settings.project.secrets.bulkAllEnv', 'All plain')}
                  </Button>
                </div>
              </div>

              <ul className="scrollbar-sleek max-h-56 divide-y divide-border/60 overflow-y-auto rounded-md border border-border/60">
                {rows.map((row) => (
                  <li key={row.key} className="flex items-center justify-between gap-2 px-3 py-1.5">
                    <div className="flex min-w-0 items-center gap-2">
                      {row.mode === 'sealed' || row.mode === 'direct' ? (
                        <ShieldCheck className="size-3.5 shrink-0 text-status-success" />
                      ) : (
                        <Variable className="size-3.5 shrink-0 text-muted-foreground" />
                      )}
                      <span className="truncate font-mono text-xs">{row.key}</span>
                    </div>
                    <Select
                      value={row.mode}
                      disabled={busy}
                      onValueChange={(value) => {
                        if (isClassification(value)) {
                          setOverrides((prev) => ({ ...prev, [row.key]: value }))
                        }
                      }}
                    >
                      <SelectTrigger className="h-7 w-40 shrink-0">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="sealed">
                          {t('settings.project.secrets.modeSealed', 'Sealed secret')}
                        </SelectItem>
                        <SelectItem value="direct">
                          {t('settings.project.secrets.modeDirect', 'Direct secret')}
                        </SelectItem>
                        <SelectItem value="env">
                          {t('settings.project.secrets.modeEnv', 'Plain env var')}
                        </SelectItem>
                        <SelectItem value="skip">
                          {t('settings.project.secrets.modeSkip', 'Skip')}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button
              type="button"
              disabled={busy || activeCount === 0}
              onClick={() => void handleSubmit()}
            >
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {t('settings.project.secrets.importSubmit', 'Import {{count}} item(s)', {
                count: activeCount
              })}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
