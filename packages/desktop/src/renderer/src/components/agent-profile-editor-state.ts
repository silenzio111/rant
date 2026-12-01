import { create } from 'zustand'
import type { AgentProfileFields, AgentProfile } from '@antumi/protocol'
import type { AgentProfileTemplate } from '../agent-profile-templates'
import { selectSquad, useCore } from '../core-store'

// The profile editor's own view state. Kept apart from the agents page so a link from a chat or a
// mention opens the editor without pulling the page's code into wherever it is offered.
export const useProfileEditor = create<{ editorKey: string; view: 'list' | 'editor'; templatesOpen: boolean; profile: AgentProfile | null; seed: AgentProfileFields | null; template: AgentProfileTemplate | null }>(() => ({ editorKey: crypto.randomUUID(), view: 'list', templatesOpen: false, profile: null, seed: null, template: null }))

export function openAgentProfile(id: string): void {
  const profile = useCore.getState().agentProfiles[id]
  if (!profile) return
  selectSquad(null)
  useCore.setState({ agentProfilesTab: 'profiles' })
  useProfileEditor.setState({ editorKey: crypto.randomUUID(), view: 'editor', templatesOpen: false, profile, seed: null, template: null })
}

export function editAgentProfile(seed: AgentProfileFields): void {
  selectSquad(null)
  useCore.setState({ agentProfilesTab: 'profiles' })
  useProfileEditor.setState({ editorKey: crypto.randomUUID(), view: 'editor', templatesOpen: false, profile: null, seed, template: null })
}
