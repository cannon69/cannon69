export type Level = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export type Mode = 'auto' | 'tip' | 'off'

export type Pick = { level: Level; why: string }

// A prompt he sent, with its pick (null: his own level is right), waiting for its turn.
export type Waiting = { text: string; at: number; pick: Pick | null }

export type Tip = { label: string; command: string; note: string }

export type Choice = Pick & {
  turnId: string
  mode: Mode
  from?: Level
  model?: string
  tip: Tip | null
  isApplied: boolean
  isHidden: boolean
  isDone: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'effort-picker': {
      pending: Waiting[]
      current: Choice | null
    }
  }
}
