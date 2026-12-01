import { t } from './i18n'
import { showError } from './core-store'
import { reasonText } from './labels'
import { cleanWorktrees } from './worktree-store'
import { cleanOneByOne, type CleanProgress } from './worktree-cleaning'
import { askConfirm } from './confirm-dialog'

const CLEAN_NOTE = () => t('WorktreeManager.branchesAndCommitsAreKeptWorktreesAreRecreated')

// Asks first, then says what was kept and why; what went needs no word. Null when the user declined.
export async function cleanWithConfirm(paths: readonly string[], subject: string, onProgress?: (progress: CleanProgress) => void): Promise<CleanProgress | null> {
  if (paths.length === 0 || !await askConfirm({ message: t('WorktreeManager.clean', { subject: subject, CLEAN_NOTE: CLEAN_NOTE() }), confirm: t('SettingsPage.cleanup'), danger: true })) return null
  const progress = await cleanOneByOne(paths, (path) => cleanWorktrees([path]), onProgress)
  if (progress.failed.size > 0) {
    const reasons = [...new Set([...progress.failed.values()].map((reason) => reasonText(reason, reason)))]
    showError(t('WorktreeManager.worktreesWereNotCleaned', { value1: progress.failed.size, value2: reasons.join('；') }))
  }
  return progress
}
