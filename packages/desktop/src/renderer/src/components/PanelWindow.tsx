import { Suspense, lazy } from 'react'
import type { PanelKind } from '../../../shared/panel-window'
import { useCore } from '../core-store'
import { usePanelWindowShortcuts } from '../panel-shortcuts'
import { BrowserSidePanel } from './BrowserSidePanel'
import { ErrorToast } from './ErrorToast'
import { ProjectTrustDialog } from './ProjectTrustDialog'
import { useOccludesBrowser } from '../browser-occlusion'

// The one tool this window shows, read when the window opens rather than all four at once.
const FilesPanel = lazy(() => import('./FilesPanel').then((module) => ({ default: module.FilesPanel })))
const GitPanel = lazy(() => import('./GitPanel').then((module) => ({ default: module.GitPanel })))
const SearchPalette = lazy(() => import('./SearchPalette').then((module) => ({ default: module.SearchPalette })))
const TerminalPanel = lazy(() => import('./TerminalPanel').then((module) => ({ default: module.TerminalPanel })))

// One panel, filling a window that can move to another display or become its own desktop.
export function PanelWindow({ kind }: { kind: PanelKind }) {
  const search = useCore((state) => state.search)
  const error = useCore((state) => state.error)
  useOccludesBrowser(Boolean(error))
  usePanelWindowShortcuts(kind)
  return (
    <div className="app panel-window">
      <Suspense fallback={null}>
        {kind === 'browser' ? <BrowserSidePanel windowed /> : kind === 'files' ? <FilesPanel windowed /> : kind === 'git' ? <GitPanel windowed /> : <TerminalPanel windowed />}
        {kind === 'files' && search && <SearchPalette initial={search} />}
      </Suspense>
      <ProjectTrustDialog />
      {error && <ErrorToast message={error} />}
    </div>
  )
}
