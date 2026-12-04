import { app, BrowserWindow } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import {
  getDefaultWakaTimeSettings,
  normalizeWakaTimeSettings,
  type WakaTimeActivityEvent,
  type WakaTimeHealthCheckResult,
  type WakaTimeSettings,
  type WakaTimeStatusSnapshot,
  type WakaTimeTodaySummary
} from '../../shared/wakatime/wakatime-types'
import { clearWakaTimeApiKey, saveWakaTimeApiKey } from './wakatime-api-key-store'
import { WakaTimeAgentWorkTracker } from './wakatime-agent-work-tracker'
import { WakaTimeHeartbeatEngine } from './wakatime-heartbeat-engine'

const STATUS_BROADCAST_DEBOUNCE_MS = 150

class WakaTimeService {
  private engine: WakaTimeHeartbeatEngine | null = null
  private agentTracker: WakaTimeAgentWorkTracker | null = null
  private broadcastTimer: ReturnType<typeof setTimeout> | null = null
  private heartbeatIntervalMs = 120_000

  public initialize(store: Store): void {
    if (this.engine) {
      this.reconcileSettings(store.getSettings().wakatime)
      return
    }
    const settings = normalizeWakaTimeSettings(
      store.getSettings().wakatime,
      getDefaultWakaTimeSettings()
    )
    this.heartbeatIntervalMs = settings.heartbeatIntervalSeconds * 1000
    this.engine = new WakaTimeHeartbeatEngine({
      appVersion: app.getVersion(),
      settings,
      onStatusChanged: () => this.scheduleBroadcast()
    })
    this.agentTracker = new WakaTimeAgentWorkTracker({
      store,
      getKeepaliveIntervalMs: () => this.heartbeatIntervalMs,
      onEmitActivity: (event) => this.engine?.recordActivity(event),
      onAiTurnCompleted: (project, projectFolder) =>
        this.engine?.scheduleAiHeartbeatSync(project, projectFolder),
      onActiveCountChanged: () => this.scheduleBroadcast()
    })
    this.agentTracker.start()
    void this.engine.initialize()
  }

  public reconcileSettings(raw: Partial<WakaTimeSettings> | undefined): void {
    if (!this.engine) {
      return
    }
    const normalized = normalizeWakaTimeSettings(raw, getDefaultWakaTimeSettings())
    this.heartbeatIntervalMs = normalized.heartbeatIntervalSeconds * 1000
    this.engine.updateSettings(normalized)
  }

  public recordActivity(event: WakaTimeActivityEvent): void {
    this.engine?.recordActivity(event)
  }

  public notifyAiActivity(project?: string, projectFolder?: string): void {
    this.engine?.scheduleAiHeartbeatSync(project, projectFolder)
  }

  public async flush(): Promise<WakaTimeStatusSnapshot | null> {
    if (!this.engine) {
      return null
    }
    await this.engine.flush()
    return this.engine.getSnapshot()
  }

  public togglePause(): WakaTimeStatusSnapshot | null {
    if (!this.engine) {
      return null
    }
    this.engine.togglePause()
    return this.engine.getSnapshot()
  }

  public async setApiKey(apiKey: string): Promise<WakaTimeStatusSnapshot | null> {
    await saveWakaTimeApiKey(apiKey)
    if (!this.engine) {
      return null
    }
    await this.engine.refreshCredentials()
    void this.engine.ensureCliReady().then((cli) => {
      if (cli) {
        void this.engine?.refreshToday(true)
      }
    })
    return this.engine.getSnapshot()
  }

  public async clearApiKey(): Promise<WakaTimeStatusSnapshot | null> {
    await clearWakaTimeApiKey()
    if (!this.engine) {
      return null
    }
    await this.engine.refreshCredentials()
    return this.engine.getSnapshot()
  }

  public async installCli(): Promise<WakaTimeStatusSnapshot | null> {
    if (!this.engine) {
      return null
    }
    await this.engine.ensureCliReady(true)
    return this.engine.getSnapshot()
  }

  public async refreshToday(force = true): Promise<WakaTimeTodaySummary | null> {
    if (!this.engine) {
      return null
    }
    return this.engine.refreshToday(force)
  }

  public async runHealthCheck(): Promise<WakaTimeHealthCheckResult> {
    if (!this.engine) {
      return {
        checkedAt: Date.now(),
        ok: false,
        items: [
          {
            id: 'service',
            label: 'WakaTime service',
            status: 'error',
            detail: 'Service not initialized'
          }
        ]
      }
    }
    return this.engine.runHealthCheck()
  }

  public getStatus(): WakaTimeStatusSnapshot | null {
    const snapshot = this.engine?.getSnapshot()
    if (!snapshot) {
      return null
    }
    return {
      ...snapshot,
      activeAgentCount: this.agentTracker?.activeCount ?? 0
    }
  }

  public async dispose(): Promise<void> {
    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer)
      this.broadcastTimer = null
    }
    this.agentTracker?.dispose()
    this.agentTracker = null
    if (this.engine) {
      await this.engine.dispose()
    }
  }

  private scheduleBroadcast(): void {
    if (this.broadcastTimer) {
      return
    }
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null
      const snapshot = this.getStatus()
      if (!snapshot) {
        return
      }
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send('wakatime:status-changed', snapshot)
        }
      }
    }, STATUS_BROADCAST_DEBOUNCE_MS)
  }
}

export const wakatimeService = new WakaTimeService()
