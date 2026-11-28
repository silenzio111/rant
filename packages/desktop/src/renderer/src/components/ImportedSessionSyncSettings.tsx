import { useState } from 'react'
import { perform, setChatSettings, useCore } from '../core-store'
import { t } from '../i18n'
import { Segmented, SettingsRow } from './SettingsControls'

type SyncResult = { checked: number; skipped: number; failed: number }

export function ImportedSessionSyncSettings() {
  const mode = useCore((state) => state.chatSettings?.importedSessionSync)
  const connected = useCore((state) => state.connection === 'connected')
  const [syncing, setSyncing] = useState(false)
  const [result, setResult] = useState<SyncResult | null>(null)

  if (mode === undefined) return null

  async function sync() {
    setSyncing(true)
    setResult(null)
    try {
      setResult(await perform((rpc) => rpc.call('sessionImports.sync', {})) ?? null)
    } finally {
      setSyncing(false)
    }
  }

  return (
    <>
      <SettingsRow
        label={t('ImportedSessionSyncSettings.title')}
        description={t('ImportedSessionSyncSettings.description')}
        control={(labelId) => (
          <Segmented
            labelId={labelId}
            value={mode}
            options={[
              { value: 'auto', label: t('ImportedSessionSyncSettings.auto') },
              { value: 'manual', label: t('ImportedSessionSyncSettings.manual') }
            ]}
            onChange={(importedSessionSync) => void setChatSettings({ importedSessionSync })}
          />
        )}
      />
      <SettingsRow
        label={t('ImportedSessionSyncSettings.syncAll')}
        description={<span role="status">{result
          ? t('ImportedSessionSyncSettings.result', result)
          : t('ImportedSessionSyncSettings.syncAllDescription')}</span>}
        control={() => (
          <button type="button" className="button" disabled={syncing || !connected} onClick={() => void sync()}>
            {syncing ? t('ImportedSessionSyncSettings.syncing') : t('ImportedSessionSyncSettings.syncNow')}
          </button>
        )}
      />
    </>
  )
}
