import { t } from '../i18n'
import { selectTask } from '../core-store'

// The way back from a task to the board, at the start of its header; Esc goes there too.
export function BoardCrumb() {
  return (
    <span className="board-crumb">
      <button type="button" className="board-crumb-link" data-tooltip={t('TaskBoard.backToTaskBoardEsc')} onClick={() => selectTask(null)}>{t('GitInspector.task')}</button>
      <span className="board-crumb-sep" aria-hidden="true">/</span>
    </span>
  )
}
