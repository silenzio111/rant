import { useEffect, useState } from 'react'
import { t } from '../i18n'

export function LocalPreviewFrame({ path, src, title, awake }: {
  path: string; src: string; title: string; awake: boolean
}) {
  const bridge = typeof window === 'undefined' ? undefined : window.antumi
  const create = bridge?.previewCreate
  const remove = bridge?.previewRemove
  const [preview, setPreview] = useState<{ source: string; url: string | null } | null>(null)
  useEffect(() => {
    if (!create) return
    let cancelled = false
    let created: string | undefined
    void create(path).then((url) => {
      if (typeof url !== 'string' || !url.startsWith('antumi-preview://')) throw new Error('Preview unavailable')
      if (cancelled) void remove?.(url)
      else {
        created = url
        setPreview({ source: src, url })
      }
    }).catch(() => {
      if (!cancelled) setPreview({ source: src, url: null })
    })
    return () => {
      cancelled = true
      if (created) void remove?.(created)
    }
  }, [create, remove, path, src])

  const local = preview?.source === src ? preview : null
  const url = create ? local?.url : src
  if (!url) {
    return <p className="chat-preview-note muted">{t(local ? 'ChatPreviewCard.couldNotDisplayThisFile' : 'ChatPreviewCard.preparingPreview')}</p>
  }
  return <iframe className="chat-preview-frame" title={title} src={url} sandbox="allow-scripts" referrerPolicy="no-referrer" inert={!awake} />
}
