import { useSyncExternalStore } from 'react'
import { DocumentIcon } from './icons'

type FileIcons = typeof import('../file-icons')

// The icon theme is a large manifest and a URL for every icon in it: read on the first icon drawn,
// never at startup, and shared by every icon after it.
let icons: FileIcons | null = null
let loading: Promise<FileIcons | null> | null = null
const listeners = new Set<() => void>()

function load(): void {
  loading ??= import('../file-icons').then(
    (module) => {
      icons = module
      for (const listener of listeners) listener()
      return module
    },
    () => {
      loading = null
      return null
    }
  )
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!icons) load()
  return () => { listeners.delete(listener) }
}

function snapshot(): FileIcons | null {
  return icons
}

export function FileTypeIcon({ path, directory = false, expanded = false, root = false, dark }: {
  path: string; directory?: boolean; expanded?: boolean; root?: boolean; dark: boolean
}) {
  // Server-rendered markup (tests, previews) draws the fallback: the theme arrives in the browser.
  const theme = useSyncExternalStore(subscribe, snapshot, () => null)
  const url = theme ? theme.fileIconUrl(theme.fileIconId(path, { directory, expanded, root, dark })) : undefined
  return <span className="file-tree-icon" aria-hidden>
    {url ? <img src={url} alt="" width={16} height={16} loading="lazy" decoding="async" /> : <DocumentIcon />}
  </span>
}
