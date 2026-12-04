import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const BAND = {
  plugin: 'usage-meter',
  component: 'AbovePrompt',
  requestId: 'above-prompt',
  props: {
    hasSurvey: false,
    isWorking: false,
    maxRows: 12,
    bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 11 },
    view: {},
  },
} as const

// 2026-10-23 12:00 PT.
const NOON = Date.UTC(2026, 9, 23, 19, 0)
const MINUTE = 60_000

// Nothing sits beneath the plugin: these hooks stand for the engine.
function engine(on: On, commands: string[] = []) {
  const clock = mock.clock(on, { now: NOON })
  mock.store(on)
  const sent: { text: string; kind: string }[] = []
  const filled: string[] = []
  const ran: string[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 's1' }))
  on('session.usage', () => ({
    value: {
      startedAt: NOON,
      context: { tokens: 124_000, window: 200_000, percent: 62 },
      rateLimits: [
        { kind: 'five_hour', percentUsed: 41, resetsAt: '2026-10-23T22:10:00Z' },
        { kind: 'seven_day', percentUsed: 18 },
      ],
    },
  }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('prompt.submit', (_, e) => {
    sent.push({ text: e.text, kind: e.origin.kind })

    return { text: e.text }
  })
  on('prompt.fill', (_, e) => {
    filled.push(e.text)

    return { isFilled: true }
  })
  on('command.list', () => ({
    value: commands.map(name => ({ name, description: name, source: 'plugin' as never })),
  }))
  on('command.run', (_, e) => {
    ran.push(e.command)

    return { text: 'ok' }
  })
  on('ui.toast', () => ({ value: undefined }))
  on('ui.render', ($, e) => {
    const { Box } = $.ui.resolve(e)

    return <Box />
  })

  return { clock, sent, filled, ran }
}

const typed = (text: string) => ({ text, wait: false, origin: { kind: 'composer' as const } })

const lastReply = { answer: 'ok', durationMs: 1000, isAborted: false, turnId: 't1', reason: 'answer' as const }

test('the line shows chat size, limits in Pacific time and the warm countdown, on terminal and desktop', async ($, on) => {
  const { clock } = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.complete(lastReply)
  await clock.advance(10 * MINUTE)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    const line = await ui.find({ type: 'Text', text: /Chat 62% full/ })
    expect(line?.text).toContain('Chat 62% full (124K of 200K)')
    expect(line?.text).toContain('5-hour 41% used, resets 3:10 PM')
    expect(line?.text).toContain('week 18%')
    expect(line?.text).toContain('warm 50m left')
    await ui.unmount()
  }
})

test('a message to a cold chat is held, and each button does its job', async ($, on) => {
  const { clock, sent, filled, ran } = engine(on, ['handoff'])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.complete(lastReply)
  await clock.advance(80 * MINUTE)

  // A scheduled task and a "go:" message are never held.
  const scheduled = await $.prompt.submit({ text: 'daily digest', wait: false, origin: { kind: 'scheduled-trigger' } })
  expect(scheduled.drop).toBeUndefined()
  const forced = await $.prompt.submit(typed('go: keep going'))
  expect(forced.text).toBe('go: keep going')

  const first = await $.prompt.submit(typed('keep going'))
  expect(first.drop).toBe('Usage Meter: this chat went cold. Check the card above.')

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /went cold/ }))?.text).toBe(
      'This chat went cold 20m ago. Sending makes Claude reread about 124K tokens.',
    )
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'cancel' })
  expect(filled).toEqual(['keep going'])
  expect(await ui.find({ type: 'Text', text: /went cold/ })).toBeUndefined()

  await $.prompt.submit(typed('keep going'))
  await ui.press({ key: 'start-fresh' })
  expect(ran).toEqual(['handoff'])

  await $.prompt.submit(typed('keep going'))
  await ui.press({ key: 'send-anyway' })
  expect(sent.at(-1)).toEqual({ text: 'keep going', kind: 'plugin' })
  // Once he chose, the next message goes straight through.
  const again = await $.prompt.submit(typed('and the outline'))
  expect(again.drop).toBeUndefined()
  await ui.unmount()
})

test('a held message no card shows goes through after the wait', async ($, on) => {
  const { clock, sent } = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.complete(lastReply)
  await clock.advance(80 * MINUTE)

  const held = await $.prompt.submit(typed('keep going'))
  expect(held.drop).toBeDefined()
  await clock.advance(30_000)
  expect(sent.at(-1)).toEqual({ text: 'keep going', kind: 'plugin' })
})

test('a warm or small chat is never held', async ($, on) => {
  const { clock } = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.complete(lastReply)
  await clock.advance(30 * MINUTE)
  const warm = await $.prompt.submit(typed('next step'))
  expect(warm.drop).toBeUndefined()
})
