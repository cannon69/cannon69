import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

const BAND = {
  plugin: 'handoff',
  component: 'AbovePrompt',
  surface: 'terminal',
  props: {
    hasSurvey: false,
    isWorking: false,
    maxRows: 12,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 12 },
    view: {},
  },
} as const

const RUN = { args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } } as const

const NOTE = JSON.stringify({
  did: ['The outline is done.'],
  next: ['Write the first draft.'],
  unsure: ['Whether the intro is too long.'],
  files: ['docs/outline.md'],
  keep: ['Short sentences.'],
})

// The note is stamped in the machine's own time zone, so the expected stamp is
// worked out here from the same moment with the Date local getters.
const NOW = Date.UTC(2026, 9, 23, 5, 30)
const pad = (n: number) => String(n).padStart(2, '0')
const AT = new Date(NOW)
const DAY = `${AT.getFullYear()}-${pad(AT.getMonth() + 1)}-${pad(AT.getDate())}`
const HOUR = pad(AT.getHours())
const MINUTE = pad(AT.getMinutes())

type World = {
  files: Record<string, string>
  commands: string[]
  sent: string[]
  toasts: string[]
  hasClear: boolean
}

// The engine, as far as the mod reaches it. A /clear ends the session, as the
// engine's own does, so the mod's session.end hook hears it.
function engine($: Engine, on: On, world: World) {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.root', () => ({ value: '/proj' }))
  on('session.id', () => ({ value: 'local_abcdef12-3456-7890' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000, percent: 10 }, rateLimits: [] } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('command.list', () => ({
    value: world.hasClear ? [{ name: 'clear', description: 'Start over', source: 'builtin' } as never] : [],
  }))
  on('command.run', async (_, e) => {
    world.commands.push(e.command)
    if (e.command === 'clear') {
      await $.session.end({ reason: 'clear', sessionId: 'old', resume: { id: 'old' } })
    }
    return { text: '' }
  })
  on('model.fork', () => ({
    value: {
      isAnswered: true,
      text: NOTE,
      usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
  }))
  on('fs.read', (_, e) => (e.path in world.files ? { value: world.files[e.path]! } : { deny: 'missing' }))
  on('fs.write', (_, e) => {
    world.files[e.path] = e.text
    return { value: undefined }
  })
  on('prompt.submit', (_, e) => {
    world.sent.push(e.text)
    return { text: e.text }
  })
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', (_, e) => {
    world.toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.copy', () => ({ value: { isCopied: true } }))
  on('ui.render', ($$, e) => {
    const { Text } = $$.ui.resolve(e)
    return <Text>beneath</Text>
  })
}

const freshWorld = (hasClear = true): World => ({
  files: {},
  commands: [],
  sent: [],
  toasts: [],
  hasClear,
})

test('/handoff saves the note and starts a fresh chat from it', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const world = freshWorld()
  engine($, on, world)

  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  const ran = await $.command.run({ command: 'handoff', ...RUN })
  await clock.settle()

  const path = `.claude/handoffs/${DAY}-${HOUR}${MINUTE}-abcdef12.md`
  expect(path).toMatch(/^\.claude\/handoffs\/\d{4}-\d{2}-\d{2}-\d{4}-abcdef12\.md$/)
  expect(ran.text).toBe(`Handoff note saved to ${path}. Starting a fresh chat from it.`)
  // The note is the only file written.
  expect(Object.keys(world.files)).toEqual([`/proj/${path}`])
  const note = world.files[`/proj/${path}`]!
  expect(note.startsWith(`# Handoff note\n\n${DAY} ${HOUR}:${MINUTE} · from chat abcdef12\n\n`)).toBe(true)
  expect(note).toContain('## Done\n- The outline is done.')
  expect(note).toContain('## Next\n- Write the first draft.')
  expect(note).toContain('## Unsure\n- Whether the intro is too long.')
  expect(note).toContain('## Files that matter\n- docs/outline.md')
  expect(note).toContain('## Keep in mind\n- Short sentences.')
  expect(note).not.toContain('video')
  expect(note).not.toContain('\u2014')

  await clock.advance(300)
  expect(world.commands).toEqual(['clear'])
  await clock.advance(300)
  expect(world.sent).toHaveLength(1)
  expect(world.sent[0]!.startsWith(`Picking up from a handoff note. Read it and carry on: ${path}\n\n# Handoff note`)).toBe(true)
  expect(world.toasts).toEqual([])
})

test('without a way to start over, the note is saved and copied instead', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const world = freshWorld(false)
  engine($, on, world)

  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'handoff', ...RUN })
  await clock.advance(300)

  expect(world.commands).toEqual([])
  expect(world.sent).toEqual([])
  expect(world.toasts).toEqual(['Handoff saved. Open a new chat and paste.'])
  expect(Object.keys(world.files)).toEqual([`/proj/.claude/handoffs/${DAY}-${HOUR}${MINUTE}-abcdef12.md`])
})

test('the band offers a handoff past 60% and keeps quiet for 10 points after Not now', async ($, on) => {
  const world = freshWorld()
  engine($, on, world)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })

  const measure = (fill: number) =>
    $.session.measure({ context: { window: 200000, percent: fill }, rateLimits: [], changed: ['context'] })

  const band = await $.ui.mount(BAND)
  expect(await band.find({ type: 'Text', text: /getting long/ })).toBeUndefined()

  await measure(72)
  await band.redraw()
  expect((await band.find({ type: 'Text', text: /getting long/ }))?.text).toBe(
    'This chat is getting long (72% full). Hand off to a fresh one? ',
  )
  expect((await band.find({ type: 'Text', text: /beneath/ }))?.text).toBe('beneath')

  await band.press({ key: 'later' })
  expect(await band.find({ type: 'Text', text: /getting long/ })).toBeUndefined()

  await measure(78)
  await band.redraw()
  expect(await band.find({ type: 'Text', text: /getting long/ })).toBeUndefined()

  await measure(83)
  await band.redraw()
  expect((await band.find({ type: 'Text', text: /83% full/ }))?.text).toBeDefined()

  await band.redraw({ ...BAND.props, isWorking: true })
  expect(await band.find({ type: 'Text', text: /getting long/ })).toBeUndefined()
  await band.unmount()
})
