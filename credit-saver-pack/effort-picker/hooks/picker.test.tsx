import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, PromptOrigin } from 'claude-code'

import { pickFor } from './register'

const BAND = {
  plugin: 'effort-picker',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isWorking: true,
    maxRows: 12,
    bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 11 },
    view: {},
  },
} as const

const OPUS = 'claude-opus-5-5'
const SONNET = 'claude-sonnet-5-5'
const TYPED: PromptOrigin = { kind: 'composer' }

// Everything beneath the plugin, standing for the engine. Each model request
// that reaches the bottom records the effort it was sent with.
function engine(on: On) {
  mock.store(on)
  mock.clock(on, { now: 1_000 })
  const efforts: string[] = []
  const filled: string[] = []
  const toasts: string[] = []
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_, e) {
    efforts.push(`${e.agentId === undefined ? '' : 'helper '}${String(e.effort)}`)

    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn' as const, usage: null }
  })
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('prompt.fill', (_, e) => {
    filled.push(e.text)

    return { isFilled: true }
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine band</Text>
  })

  return { efforts, filled, toasts }
}

async function send($: Engine, text: string, turnId: string, origin: PromptOrigin = TYPED) {
  await $.prompt.submit({ text, wait: false, origin })
  await $.turn.start({ text, turnId })
}

async function request(
  $: Engine,
  turnId: string,
  index: number,
  { effort = 'medium', model = OPUS, messageCount = 9, agentId }: { effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'; model?: string; messageCount?: number; agentId?: string } = {},
) {
  const stream = $.turn.step({ turnId, index, model, effort, messageCount, ...(agentId === undefined ? {} : { agentId }) })
  for await (const _ of stream) {
    // the stand-in engine streams no chunks
  }

  return stream.result
}

const finish = { answer: 'done', durationMs: 1000, isAborted: false, reason: 'answer' as const }

// The pack starts in suggest-only mode; these tests switch to auto first.
async function auto($: Engine) {
  await $.command.run({ command: 'effort-picker', args: 'auto', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
}

test("the four questions, risk first, and anything in your voice runs high", () => {
  expect(pickFor('Edit the whole video while I sleep')?.level).toBe('xhigh')
  expect(pickFor('Run a security audit on the members app')?.level).toBe('max')
  expect(pickFor('Fix the price on the sales page')).toEqual({ level: 'high', why: "it's in your voice" })
  expect(pickFor('Send the invoice to Hostinger')?.why).toBe('a mistake could cost you money')
  expect(pickFor('Write me three hooks for the mods video')?.level).toBe('high')
  expect(pickFor('Should I raise the price this week?')?.level).toBe('high')
  expect(pickFor('The render keeps failing at frame 900')?.level).toBe('high')
  // A lookup that names an email is not copy.
  expect(pickFor('Where is the Beehiiv welcome email ID kept?')?.level).toBe('low')
  expect(pickFor('Where did we save the render?')).toEqual({ level: 'low', why: 'a quick back-and-forth' })
  expect(pickFor('Make it shorter')?.level).toBe('low')
  expect(pickFor('Rename the folder to best-claude-mods')?.level).toBe('low')
  // Confirmations and everything else keep his own level.
  expect(pickFor('do it')).toBeNull()
  expect(pickFor('yes')).toBeNull()
  expect(pickFor('Set up the Make scenario for the new form and map the fields to Beehiiv custom fields')).toBeNull()
})

test('a costly message runs high, the band says why on terminal and desktop, and Higher counts from the next request', async ($, on) => {
  const { efforts } = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await auto($)

  await send($, 'Draft the email to the sponsor about the $15K deal', 't1')
  await request($, 't1', 0)
  expect(efforts).toEqual(['high'])

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /^Effort/ }))?.text).toBe(
      "Effort high for this message, up from medium: it's in your voice.",
    )
    expect(await ui.find({ type: 'Text', text: 'engine band' })).toBeDefined()
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'higher' })
  await request($, 't1', 1)
  expect(efforts).toEqual(['high', 'xhigh'])
  expect((await ui.find({ type: 'Text', text: /^Effort/ }))?.text).toBe(
    'Effort xhigh for this message, up from medium: your call.',
  )

  // A helper's requests keep their own level.
  await request($, 't1', 2, { agentId: 'a1' })
  expect(efforts.at(-1)).toBe('helper medium')

  // Once the turn ends the line stays, without the buttons, until the next message.
  await $.turn.complete({ ...finish, turnId: 't1' })
  expect(await ui.find({ key: 'higher' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^Effort xhigh/ })).toBeDefined()
  await send($, 'thanks', 't2')
  await request($, 't2', 0)
  expect(efforts.at(-1)).toBe('medium')
  expect(await ui.find({ type: 'Text', text: /^Effort/ })).toBeUndefined()
  await ui.unmount()
})

test('a quick question goes low, and a fresh Opus chat gets the Sonnet tip', async ($, on) => {
  const { efforts, filled, toasts } = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await auto($)

  await send($, 'Where did we save the render?', 't1')
  await request($, 't1', 0, { messageCount: 1 })
  expect(efforts).toEqual(['low'])

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /^Sonnet/ }))?.text).toBe(
    'Sonnet handles quick back-and-forth fine, for less of your plan.',
  )
  await ui.press({ key: 'switch-model' })
  expect(filled).toEqual(['/model sonnet'])
  expect(toasts).toEqual(['Press Enter to switch. It counts from your next message.'])
  expect(await ui.find({ type: 'Text', text: /^Sonnet/ })).toBeUndefined()
  await ui.unmount()
})

test('a long job handed off runs xhigh, and on Sonnet the tip says Opus', async ($, on) => {
  const { efforts } = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await auto($)

  await send($, 'Cut the whole video from C0870 overnight, I will be back at 8', 't1')
  await request($, 't1', 0, { model: SONNET })
  expect(efforts).toEqual(['xhigh'])
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /^A long, hard job/ }))?.text).toBe('A long, hard job goes better on Opus.')
  await ui.unmount()
})

test('left alone: scheduled tasks, "go:", a slash command, and a level you set to max yourself', async ($, on) => {
  const { efforts } = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  await send($, 'Send the daily digest', 't1', { kind: 'scheduled-trigger' } as PromptOrigin)
  await request($, 't1', 0)
  await send($, 'go: fix the invoice bug', 't2')
  await request($, 't2', 0)
  await send($, 'Fix the invoice bug', 't3')
  await request($, 't3', 0, { effort: 'max' })
  expect(efforts).toEqual(['medium', 'medium', 'max'])

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^Effort/ })).toBeUndefined()
  await ui.unmount()
})

test('it only suggests by default until you press Use, off stops it, and auto sets it for you', async ($, on) => {
  const { efforts } = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const run = (args: string) =>
    $.command.run({ command: 'effort-picker', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

  await send($, 'Should I raise the price this week?', 't1')
  await request($, 't1', 0)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^Effort/ }))?.text).toBe(
    "Effort high would fit this message (you're on medium): a mistake could cost you money.",
  )
  await ui.press({ key: 'use' })
  await request($, 't1', 1)
  expect(efforts).toEqual(['medium', 'high'])

  expect((await run('off')).text).toBe('Effort Picker is off. Type /effort-picker to turn it back on.')
  expect(await ui.find({ type: 'Text', text: /^Effort/ })).toBeUndefined()
  await send($, 'Should I raise the price this week?', 't2')
  await request($, 't2', 0)
  expect(efforts.at(-1)).toBe('medium')
  await ui.unmount()

  expect((await run('')).text).toBe('Effort Picker only suggests now. Press the button above the prompt to use its pick.')
  expect((await run('auto')).text).toBe('Effort Picker is on. It sets the effort for each message you send, for that message only.')
})
