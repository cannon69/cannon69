// One row of "where it went": a kind of work and its percent of the week.
export type Slice = { label: string; share: number }
export type Leak = { title: string; why: string; fix: string; share: number }
export type Chat = { title: string; share: number; daysAgo: number; helpers: number }
export type Report = {
  slices: Slice[]
  leaks: Leak[]
  chats: Chat[]
  chatCount: number
  helperCount: number
  messageCount: number
  bigShare: number
  coldCount: number
  coldShare: number
  madeAt: number
}
export type Audit = {
  phase: 'idle' | 'scanning' | 'done' | 'empty' | 'error'
  read: number
  total: number
  report?: Report
  problem?: string
}

declare module 'claude-code' {
  interface PluginState {
    'usage-audit': { audit: Shaped<Audit> }
  }
}
