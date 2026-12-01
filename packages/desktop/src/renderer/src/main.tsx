import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/geist-mono/wght.css'
import '@fontsource-variable/roboto/wght.css'
import './styles.css'
import { startAppearance } from './appearance'
import { startBackgroundRest } from './background-rest'
import { startCodeFont } from './code-font'
import { startCoreConnection, useCore } from './core-store'
import { startPanelWindowHost } from './panel-window-host'
import { startPanelWindowPage, thisPanelKind } from './panel-window-page'
import { ConfirmDialog } from './components/ConfirmDialog'
import { ContactAuthorDialog } from './components/ContactAuthor'
import { WindowErrorBoundary } from './components/WindowErrorBoundary'
import { ServerFolderDialog } from './components/ServerFolderDialog'
import { applyTitleBar } from './desktop-bridge'
import { startInboxSeen } from './inbox-news'
import { startNotifications } from './notifications'
import { startDisabledAgentsMirror } from './installed-agents'
import { followPreferences } from './preferences'
import { startUnsavedEditRetries } from './unsaved-edits'
import { startUiLanguage } from './language'
import { startMaterialRipple } from './material-ripple'
import { startWorktreeUpdates } from './worktree-store'

// Each window kind loads only what it draws: the workspace, the request card, a panel's surface,
// or the settings preview. One entry for all of them would make every window parse the whole app.
const App = lazy(() => import('./App').then((module) => ({ default: module.App })))
const SettingsPage = lazy(() => import('./components/SettingsPage').then((module) => ({ default: module.SettingsPage })))
const PanelWindow = lazy(() => import('./components/PanelWindow').then((module) => ({ default: module.PanelWindow })))
const RequestPopup = lazy(() => import('./components/RequestPopup').then((module) => ({ default: module.RequestPopup })))
const PetPlayground = lazy(() => import('./components/PetPlayground').then((module) => ({ default: module.PetPlayground })))

// The card of waiting requests (main's request-popup.ts) is this page too, with only what it needs:
// the main window alone tells the user things, counts on the dock and keeps worktrees current.
const popup = location.hash === '#request-popup'
const panelKind = thisPanelKind()
// The pet's playground (components/PetPlayground.tsx): the stage with a stand-in for the app, no core.
const settingsPreview = import.meta.env.DEV && ['#pet-settings', '#settings'].includes(location.hash)
const playground = location.hash === '#pet-playground' || settingsPreview
if (settingsPreview) useCore.setState({ settingsOpen: true, settingsSection: location.hash === '#pet-settings' ? 'pet' : 'appearance' })

startUiLanguage()
followPreferences()
startMaterialRipple()

// Outside React so StrictMode's double-mount can't start two loops.
if (playground) {
  if (new URLSearchParams(location.search).has('port')) startCoreConnection('requests')
  startAppearance()
  startBackgroundRest()
  startCodeFont()
} else if (popup) {
  document.documentElement.dataset.window = 'request-popup'
  // Loaded first: the card answers main's readiness once it subscribes.
  void import('./components/RequestPopup').then(({ followRequestPopup }) => followRequestPopup(), () => {})
  startCoreConnection('requests')
  startAppearance()
  startCodeFont()
} else if (panelKind) {
  startPanelWindowPage()
  startCoreConnection()
  startAppearance()
  startBackgroundRest()
  startCodeFont()
} else {
  startCoreConnection()
  startAppearance()
  startBackgroundRest()
  startCodeFont()
  applyTitleBar()
  startUnsavedEditRetries()
  startWorktreeUpdates()
  startNotifications()
  startInboxSeen()
  startDisabledAgentsMirror()
  startPanelWindowHost()
}

const root = document.getElementById('root')
if (!root) {
  throw new Error('missing #root')
}
createRoot(root).render(
  <StrictMode>
    <WindowErrorBoundary>
      <Suspense fallback={null}>
        {settingsPreview ? <div className="app"><SettingsPage /></div> : playground ? <PetPlayground /> : popup ? <RequestPopup /> : panelKind ? <PanelWindow kind={panelKind} /> : <App />}
      </Suspense>
      <ConfirmDialog />
      <ServerFolderDialog />
    </WindowErrorBoundary>
    <ContactAuthorDialog />
  </StrictMode>
)
