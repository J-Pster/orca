import { useTranslate } from '@/i18n/use-translate'
import type {
  WakaTimeBrowserTrackMode,
  WakaTimeSettings
} from '../../../../../shared/wakatime/wakatime-types'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'

type WakaTimeTrackingGroupProps = {
  waka: WakaTimeSettings
  patchWakaTime: (patch: Partial<WakaTimeSettings>) => void
}

export function WakaTimeTrackingGroup({
  waka,
  patchWakaTime
}: WakaTimeTrackingGroupProps): React.JSX.Element {
  const t = useTranslate()

  return (
    <SettingsGroup
      title={t('wakatime.settings.trackingGroup', 'Tracked Activities')}
      description={t(
        'wakatime.settings.trackingGroupDescription',
        'Choose which Orca surfaces emit heartbeats.'
      )}
    >
      <SettingsSwitchRow
        label={t('wakatime.settings.trackEditor', 'Code editor')}
        description={t(
          'wakatime.settings.trackEditorDesc',
          'File edits, saves, cursor movement, and code reading (researching).'
        )}
        checked={waka.trackEditor}
        onChange={() => patchWakaTime({ trackEditor: !waka.trackEditor })}
      />
      <SettingsSwitchRow
        label={t('wakatime.settings.trackTerminal', 'Terminals')}
        description={t(
          'wakatime.settings.trackTerminalDesc',
          'Active terminal tabs and interactive shell work.'
        )}
        checked={waka.trackTerminal}
        onChange={() => patchWakaTime({ trackTerminal: !waka.trackTerminal })}
      />
      <SettingsSwitchRow
        label={t('wakatime.settings.trackAgents', 'AI agent sessions & chat')}
        description={t(
          'wakatime.settings.trackAgentsContinuousDesc',
          'Continuously send heartbeats while AI agents are working (including in the background) and during agent chat.'
        )}
        checked={waka.trackAgents}
        onChange={() => patchWakaTime({ trackAgents: !waka.trackAgents })}
      />
      <SettingsSwitchRow
        label={t('wakatime.settings.syncAiHeartbeats', 'Sync AI heartbeats via CLI')}
        description={t(
          'wakatime.settings.syncAiHeartbeatsDesc',
          'Invoke wakatime-cli --sync-ai-heartbeats after AI agent activity.'
        )}
        checked={waka.syncAiHeartbeats}
        onChange={() => patchWakaTime({ syncAiHeartbeats: !waka.syncAiHeartbeats })}
      />
      <SettingsSwitchRow
        label={t('wakatime.settings.trackGitReview', 'Git diffs & PR review')}
        description={t(
          'wakatime.settings.trackGitReviewDesc',
          'Categorize diff views, conflict reviews, and check details as code reviewing or debugging.'
        )}
        checked={waka.trackGitReview}
        onChange={() => patchWakaTime({ trackGitReview: !waka.trackGitReview })}
      />
      <SettingsSwitchRow
        label={t('wakatime.settings.trackBrowser', 'Embedded browser')}
        description={t(
          'wakatime.settings.trackBrowserDesc',
          'Track browsing time inside Orca browser tabs.'
        )}
        checked={waka.trackBrowser}
        onChange={() => patchWakaTime({ trackBrowser: !waka.trackBrowser })}
      />
      {waka.trackBrowser ? (
        <SettingsRow
          label={t('wakatime.settings.browserMode', 'Browser entity detail')}
          description={t(
            'wakatime.settings.browserModeDesc',
            'Domain only keeps URL paths private.'
          )}
          control={
            <SettingsSegmentedControl<WakaTimeBrowserTrackMode>
              value={waka.browserTrackMode}
              onChange={(browserTrackMode) => patchWakaTime({ browserTrackMode })}
              options={[
                { value: 'domain', label: t('wakatime.settings.domainOnly', 'Domain only') },
                { value: 'url', label: t('wakatime.settings.fullUrl', 'Full URL') }
              ]}
            />
          }
        />
      ) : null}
    </SettingsGroup>
  )
}
