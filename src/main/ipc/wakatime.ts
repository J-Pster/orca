import { ipcMain } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import type { WakaTimeActivityEvent } from '../../shared/wakatime/wakatime-types'
import { wakatimeService } from '../wakatime/wakatime-service'

function isWakaTimeActivityEvent(value: unknown): value is WakaTimeActivityEvent {
  if (!value || typeof value !== 'object') {
    return false
  }
  const candidate = value as Record<string, unknown>
  return (
    typeof candidate.entity === 'string' &&
    typeof candidate.entityType === 'string' &&
    typeof candidate.category === 'string' &&
    typeof candidate.source === 'string'
  )
}

export function registerWakaTimeHandlers(store: Store): void {
  wakatimeService.initialize(store)

  ipcMain.handle('wakatime:get-status', () => {
    return wakatimeService.getStatus()
  })

  ipcMain.on('wakatime:record-activity', (_event, payload: unknown) => {
    if (!isWakaTimeActivityEvent(payload)) {
      return
    }
    wakatimeService.recordActivity(payload)
    if (payload.isAiActivity) {
      wakatimeService.notifyAiActivity(payload.project, payload.projectFolder)
    }
  })

  ipcMain.handle('wakatime:flush', async () => {
    return wakatimeService.flush()
  })

  ipcMain.handle('wakatime:toggle-pause', () => {
    return wakatimeService.togglePause()
  })

  ipcMain.handle('wakatime:set-api-key', async (_event, apiKey: unknown) => {
    if (typeof apiKey !== 'string' || !apiKey.trim()) {
      throw new Error('WakaTime API key is required')
    }
    return wakatimeService.setApiKey(apiKey)
  })

  ipcMain.handle('wakatime:clear-api-key', async () => {
    return wakatimeService.clearApiKey()
  })

  ipcMain.handle('wakatime:install-cli', async () => {
    return wakatimeService.installCli()
  })

  ipcMain.handle('wakatime:refresh-today', async () => {
    await wakatimeService.refreshToday(true)
    return wakatimeService.getStatus()
  })

  ipcMain.handle('wakatime:health-check', async () => {
    return wakatimeService.runHealthCheck()
  })
}
