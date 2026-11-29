import { createContext, useContext } from 'react'
import type { TurnAgent } from '../chat-state'

// Who answers in a chat: the conversation as it is now, the stage each turn ran in (another
// agent's after a handoff), and the latest stage.
export type ChatAgents = { current: TurnAgent; byStage: ReadonlyMap<string, TurnAgent>; latest: string | null }

export const ChatAgent = createContext<ChatAgents>({ current: { agent: 'claude', model: null, effort: null }, byStage: new Map(), latest: null })

export function useChatAgent(): ChatAgents {
  return useContext(ChatAgent)
}
