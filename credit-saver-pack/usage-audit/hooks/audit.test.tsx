import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

// Dec 2, 2026, noon Pacific.
const NOW = Date.UTC(2026, 11, 2, 20, 0, 0)
const DAY = 24 * 60 * 60 * 1000
const CHUNK = 3 * 1024 * 1024

const PANE = {
  plugin: 'usage-audit',
  component: 'Pane',
  requestId: 'usage-audit',
  props: {
    title: 'Usage Audit',
    isFocused: true,
    bodyColumns: 90,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

type File = { text: string; mtimeMs: number }
type Disk = Record<string, File>
type ReadCall = { path: string; offset: number; length: number }

function stamp(msAgo: number): string {
  return new Date(NOW - msAgo).toISOString()
}

function usage(input: number, output: number, cacheRead: number, cacheWrite: number) {
  return { input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite }
}

// One line of an answer, as Claude Code writes it to a chat file.
function answer(sid: string, id: string, msAgo: number, content: unknown[], counts: ReturnType<typeof usage>, model = 'claude-opus-5-5') {
  return JSON.stringify({
    type: 'assistant',
    sessionId: sid,
    timestamp: stamp(msAgo),
    message: { id, role: 'assistant', model, content, usage: counts },
  })
}

const BASH = { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } }

// A chat of two answers and a helper. Effective usage, as the mod counts it
// (input + 0.1 x cache read + 2 x cache write + 5 x output):
//   answer A: re-read 10,000 + Running commands 2,000 (its count and its tool are on its second line)
//   answer B: re-read 20,000 + Writing and thinking 2,000 (past the first 3 MiB of the file)
//   helper H: 22,000
// 56,000 in all: re-reading 53.6%, helpers 39.3%, commands 3.6%, thinking 3.6%.
function chatLines(sid: string): string[] {
  return [
    JSON.stringify({ type: 'custom-title', customTitle: 'Launch emails', sessionId: sid }),
    JSON.stringify({ type: 'user', sessionId: sid, timestamp: stamp(2 * DAY), message: { role: 'user', content: 'Write the launch emails' } }),
    // Copied in from the chat this one was forked from: counted there, not here.
    answer('another-chat', 'msg_copied', 2 * DAY, [], usage(900_000, 0, 0, 0)),
    // Older than 7 days.
    answer(sid, 'msg_old', 9 * DAY, [], usage(900_000, 0, 0, 0)),
    answer(sid, 'msg_A', 2 * DAY, [{ type: 'thinking', thinking: '' }], usage(1, 1, 0, 0)),
    answer(sid, 'msg_A', 2 * DAY, [BASH], usage(1000, 200, 100_000, 0)),
    // A big tool result, so the file is read in two ranges and a line spans them.
    JSON.stringify({ type: 'user', sessionId: sid, timestamp: stamp(2 * DAY), message: { role: 'user', content: [{ type: 'tool_result', content: 'x'.repeat(CHUNK) }] } }),
    answer(sid, 'msg_B', 2 * DAY - 60_000, [{ type: 'text', text: 'Done.' }], usage(0, 400, 200_000, 0)),
  ]
}

function freshDisk(home: string, sid = 'chat-1'): Disk {
  const project = `${home}/.claude/projects/-work`

  return {
    [`${project}/${sid}.jsonl`]: { text: `${chatLines(sid).join('\n')}\n`, mtimeMs: NOW - DAY },
    [`${project}/${sid}/subagents/agent-a.jsonl`]: {
      text: `${answer(sid, 'msg_H', 2 * DAY, [BASH], usage(2000, 2000, 0, 5000))}\n`,
      mtimeMs: NOW - 2 * DAY,
    },
    [`${project}/${sid}/tool-results/big.jsonl`]: { text: `${answer(sid, 'msg_T', DAY, [], usage(900_000, 0, 0, 0))}\n`, mtimeMs: NOW - DAY },
    // Not touched in the last 7 days: never opened.
    [`${project}/stale.jsonl`]: { text: `${answer('stale', 'msg_S', DAY, [], usage(900_000, 0, 0, 0))}\n`, mtimeMs: NOW - 8 * DAY },
  }
}

// Everything beneath the mod: the disk, the clock, the environment.
type Gate = { path: string; open: Promise<void> }

function engine(on: On, disk: Disk, env: Record<string, string>, reads: ReadCall[], refusal?: string, gate?: Gate) {
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.open', () => ({ value: refusal === undefined ? { isPlaced: true } : { isPlaced: false, reason: refusal } }))
  mock.env(on, env)
  on('fs.list', (_, e) => {
    const prefix = `${e.path}/`
    const names = new Map<string, { name: string; kind: 'file' | 'dir'; size: number; mtimeMs: number; isLink: boolean }>()
    for (const [path, file] of Object.entries(disk)) {
      if (!path.startsWith(prefix)) continue
      const [name, ...rest] = path.slice(prefix.length).split('/')
      if (name === undefined) continue
      if (rest.length === 0) names.set(name, { name, kind: 'file', size: file.text.length, mtimeMs: file.mtimeMs, isLink: false })
      else if (!names.has(name)) names.set(name, { name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false })
    }

    return names.size === 0 ? { deny: 'no such folder' } : { value: [...names.values()] }
  })
  on('fs.read', async (_, e) => {
    if (gate !== undefined && e.path === gate.path) await gate.open
    const file = disk[e.path]
    if (file === undefined) return { deny: 'no such file' }
    const offset = e.offset ?? 0
    const length = e.length ?? file.text.length
    if (length > 4 * 1024 * 1024) return { deny: 'over 4 MiB' }
    reads.push({ path: e.path, offset, length })

    return { value: file.text.slice(offset, offset + length) }
  })

  return mock.clock(on, { now: NOW })
}

async function run($: Engine) {
  return $.command.run({
    command: 'usage-audit',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 100 },
  })
}

async function texts($: Engine, surface: 'terminal' | 'desktop', bodyColumns = 90): Promise<string[]> {
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns }, surface })
  const all = await ui.findAll({ type: 'Text' })
  await ui.unmount()

  return all.map(one => one.text ?? '')
}

test('the audit adds up a chat and its helper, and the pane shows it', async ($, on) => {
  const home = '/home/one'
  const disk = freshDisk(home)
  const reads: ReadCall[] = []
  const clock = engine(on, disk, { HOME: home }, reads)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })

  const said = await run($)
  expect(said.text).toMatch(/Usage Audit is open/)
  // Before the reading starts, the pane says it is looking.
  expect(await texts($, 'desktop')).toContain('Finding your chats...')

  await clock.advance(1)
  await clock.settle()

  for (const surface of ['terminal', 'desktop'] as const) {
    const seen = await texts($, surface)
    expect(seen).toContain('Usage Audit · last 7 days')
    // msg_A is one answer on two lines; the copied, old, stale and tool-results answers are left out.
    expect(seen).toContain('1 chat · 1 helper · 3 messages')
    expect(seen).toContain('WHERE IT WENT')
    expect(seen.indexOf('Re-reading long chats')).toBeGreaterThan(-1)
    expect(seen.indexOf('Re-reading long chats')).toBeLessThan(seen.indexOf('Helpers'))
    expect(seen).toContain('54%')
    expect(seen).toContain('39%')
    expect(seen).toContain('Running commands')
    expect(seen).toContain('Writing and thinking')
    expect(seen.filter(one => one === '4%')).toHaveLength(2)
    expect(seen).toContain('YOUR TOP 3 LEAKS')
    expect(seen).toContain('1. Long chats · 54%')
    expect(seen).toContain('Fix: One job per chat. /clear when you switch jobs, /handoff when a chat gets long.')
    expect(seen).toContain('2. The biggest model for everything · 100%')
    expect(seen).toContain('3. Helpers · 39%')
    expect(seen).toContain('1 helper ran. Each one starts from zero and copies your effort level.')
    expect(seen).toContain('HEAVIEST CHATS')
    expect(seen).toContain('Launch emails · 1 helper · yesterday')
    expect(seen.at(-1)).toBe('Approximate. Chats on this computer only. Free: nothing is sent to Claude.')
  }

  // A narrow pane puts the chat's note on its own line.
  const narrow = await texts($, 'terminal', 44)
  expect(narrow).toContain('Launch emails')
  expect(narrow).toContain('1 helper · yesterday')

  // The big file was read in two ranges, neither over the 4 MiB one read may answer.
  const chat = `${home}/.claude/projects/-work/chat-1.jsonl`
  const size = disk[chat]!.text.length
  expect(reads.filter(one => one.path === chat)).toEqual([
    { path: chat, offset: 0, length: CHUNK },
    { path: chat, offset: CHUNK, length: size - CHUNK },
  ])
  expect(reads.some(one => one.path.includes('stale') || one.path.includes('tool-results'))).toBe(false)
  expect(reads).toHaveLength(3)

  // A second look reads nothing again.
  await run($)
  await clock.advance(1)
  await clock.settle()
  expect(reads).toHaveLength(3)
  expect(await texts($, 'desktop')).toContain('1 chat · 1 helper · 3 messages')

  // A chat that grew is read from where the last read stopped. Scan again from the pane.
  const more = `${answer('chat-1', 'msg_C', 60_000, [{ type: 'tool_use', id: 'toolu_2', name: 'Read', input: {} }], usage(4000, 0, 0, 0))}\n`
  disk[chat] = { text: disk[chat]!.text + more, mtimeMs: NOW }
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'rescan' })
  await clock.advance(1)
  await clock.settle()
  await ui.unmount()
  expect(reads).toHaveLength(4)
  expect(reads[3]).toEqual({ path: chat, offset: size, length: more.length })
  const after = await texts($, 'desktop')
  expect(after).toContain('1 chat · 1 helper · 4 messages')
  expect(after).toContain('File work')
  expect(after).toContain('Launch emails · 1 helper · today')
})

test('no chats in the last 7 days, the home folder from USERPROFILE', async ($, on) => {
  const home = '/home/two'
  const disk: Disk = {
    [`${home}/.claude/projects/-work/old.jsonl`]: { text: `${answer('old', 'msg_1', 9 * DAY, [], usage(10, 10, 0, 0))}\n`, mtimeMs: NOW - DAY },
  }
  const reads: ReadCall[] = []
  const clock = engine(on, disk, { USERPROFILE: home }, reads)
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  await run($)
  await clock.advance(1)
  await clock.settle()
  // The file was touched this week, so it is read; its one answer is older.
  expect(reads).toHaveLength(1)
  const seen = await texts($, 'terminal')
  expect(seen).toContain('No chats in the last 7 days on this computer.')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Button', key: 'rescan' })).toBeDefined()
  await ui.unmount()
})

test('a computer with no home folder gets one plain sentence', async ($, on) => {
  const clock = engine(on, {}, {}, [])
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  await run($)
  await clock.advance(1)
  await clock.settle()
  expect(await texts($, 'terminal')).toContain("Couldn't find your Claude folder on this computer.")
})

test('where no pane can open, the command says so and reads nothing', async ($, on) => {
  const reads: ReadCall[] = []
  engine(on, freshDisk('/home/three'), { HOME: '/home/three' }, reads, 'no panes on this surface')
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  const said = await run($)
  expect(said.text).toMatch(/one could not open here/)
  expect(reads).toHaveLength(0)
})

test('while it reads, the pane counts the files', async ($, on) => {
  const home = '/home/four'
  const helper = `${home}/.claude/projects/-work/chat-1/subagents/agent-a.jsonl`
  let release = () => {}
  const open = new Promise<void>(resolve => {
    release = resolve
  })
  const clock = engine(on, freshDisk(home), { HOME: home }, [], undefined, { path: helper, open })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await run($)
  await clock.advance(1)
  // The chat is read, the helper's file is still on its way.
  expect(await texts($, 'desktop')).toContain('Reading your chats, 1 of 2')
  // A second /usage-audit while one runs starts no second scan.
  await run($)
  release()
  await clock.settle()
  expect(await texts($, 'desktop')).toContain('1 chat · 1 helper · 3 messages')
})
