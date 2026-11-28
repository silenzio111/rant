import { create } from 'zustand'
import { INITIAL_CORE_STATE, type CoreState } from './types'

export const useCore = create<CoreState>()(() => ({ ...INITIAL_CORE_STATE }))
