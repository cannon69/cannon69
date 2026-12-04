export type Limit = { kind: string; percentUsed: number; resetsAt?: string }

export type Reading = { tokens?: number; window: number; percent?: number; limits: Limit[] }

export type Held = { text: string; idleMs: number; tokens: number }

declare module 'claude-code' {
  interface PluginState {
    'usage-meter': {
      reading: Reading | null
      lastTurnEnd: number | null
      held: Held | null
      now: number
      okUntil: number
    }
  }
}
