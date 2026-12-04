import { atom, read, update } from 'claude-code'
import type { EngineInterface, PromptOrigin, Register, SessionContextUsage, SessionRateLimit, Timer } from 'claude-code'

import type { Reading } from '../types'

// On a subscription the prompt cache keeps a chat for about an hour after its
// last request; past that, the next message rereads the whole chat.
const CACHE_MS = 60 * 60 * 1000
const COLD_TOKENS = 20_000
// After "Send anyway" the chat is not held again for this long, so the
// prompt it sends (or one another mod rewrites from it) goes through.
const OK_MS = 15 * 60 * 1000
const STORE_KEY = 'lastTurnEnd'
// A held message no card has shown by then goes through, so it is never lost (Oct 26: a message another session sent
// into a thread nobody had open sat held, unseen).
const UNSEEN_MS = 30_000

const reading = atom({ plugin: 'usage-meter', key: 'reading' } as const, null)
const lastTurnEnd = atom({ plugin: 'usage-meter', key: 'lastTurnEnd' } as const, null)
const held = atom({ plugin: 'usage-meter', key: 'held' } as const, null)
const clockNow = atom({ plugin: 'usage-meter', key: 'now' } as const, 0)
const okUntil = atom({ plugin: 'usage-meter', key: 'okUntil' } as const, 0)

let ticker: Timer | undefined
// The text of the last held message a card drew; the module's own, so a reload starts it over.
let seenHeld: string | null = null

function toReading(context: SessionContextUsage, limits: readonly SessionRateLimit[]): Reading {
  return {
    tokens: context.tokens,
    window: context.window,
    percent: context.percent,
    limits: limits.map(one => ({ kind: one.kind, percentUsed: one.percentUsed, resetsAt: one.resetsAt })),
  }
}

function isPersonsOwn(origin: PromptOrigin) {
  return origin.kind === 'composer' || origin.kind === 'bridge' || (origin.kind === 'plugin' && origin.asUser === true)
}

function size(n: number) {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${Math.round(n / 1000)}K`

  return `${(n / 1_000_000).toFixed(1)}M`
}

function ago(ms: number) {
  const m = Math.max(1, Math.round(ms / 60_000))
  if (m < 60) return `${m}m`

  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

// The reset time on this machine's own clock, as "3:10 PM".
function localTime(iso: string) {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return ''
  try {
    return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(ms).replace(/\s+/g, ' ')
  } catch {
    const local = new Date(ms)
    const h = local.getHours()

    return `${h % 12 === 0 ? 12 : h % 12}:${String(local.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
  }
}

function tone(percent: number) {
  if (percent >= 95) return 'error'
  if (percent >= 80) return 'warning'

  return undefined
}

async function stamp($: EngineInterface) {
  const now = await $.clock.now()
  await update($, clockNow, () => now)
}

async function remember($: EngineInterface, at: number) {
  await update($, lastTurnEnd, () => at)
  const id = await $.session.id()
  const stored = ((await $.store.get(STORE_KEY)) ?? {}) as Record<string, number>
  const kept = Object.entries({ ...stored, [id]: at })
    .sort((a, b) => b[1] - a[1])
    .slice(0, 40)
  await $.store.set(STORE_KEY, Object.fromEntries(kept))
}

async function sendAnyway($: EngineInterface) {
  const message = await read($, held)
  if (!message) return
  const now = await $.clock.now()
  await update($, okUntil, () => now + OK_MS)
  await update($, held, () => null)
  await $.prompt.submit({ text: message.text, asUser: true })
}

async function sendIfUnseen($: EngineInterface, text: string) {
  const message = await read($, held)
  if (!message || message.text !== text || seenHeld === text) return
  $.ui.toast(`This chat went cold, so this message rereads about ${size(message.tokens)} tokens.`)
  await sendAnyway($)
}

async function startFresh($: EngineInterface) {
  const message = await read($, held)
  if (!message) return
  await update($, held, () => null)
  await $.prompt.fill({ text: message.text })
  const commands = await $.command.list()
  if (commands.some(one => one.name === 'handoff')) {
    await $.command.run({ command: 'handoff' })
  } else {
    $.ui.toast('Your message is back in the prompt box. Start a new chat and paste it there.')
  }
}

async function cancel($: EngineInterface) {
  const message = await read($, held)
  await update($, held, () => null)
  if (message) await $.prompt.fill({ text: message.text })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    const usage = await $.session.usage()
    await update($, reading, () => toReading(usage.context, usage.rateLimits))

    // A resumed chat: when its last reply came is kept across sessions.
    if ((await read($, lastTurnEnd)) === null) {
      const id = await $.session.id()
      const stored = ((await $.store.get(STORE_KEY)) ?? {}) as Record<string, number>
      const at = stored[id]
      if (typeof at === 'number') await update($, lastTurnEnd, () => at)
    }

    ticker?.cancel()
    ticker = $.clock.every(30_000, () => void stamp($))
    await stamp($)

    return started
  })

  on('session.measure', async ($, e, next) => {
    await update($, reading, () => toReading(e.context, e.rateLimits))

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      const now = await $.clock.now()
      await remember($, now)
      await stamp($)
    }

    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    const skips =
      !isPersonsOwn(e.origin) ||
      e.isMeta === true ||
      e.command !== undefined ||
      e.turnId !== undefined ||
      /^\s*go:/i.test(e.text)
    if (skips) return next(e)

    const now = await $.clock.now()
    const last = await read($, lastTurnEnd)
    if (last === null || now < (await read($, okUntil)) || now - last <= CACHE_MS) return next(e)

    const known = (await read($, reading))?.tokens
    const tokens = known ?? (await $.session.usage({ breakdown: 'summary' })).context.breakdown?.totalTokens ?? 0
    if (tokens < COLD_TOKENS) return next(e)

    // Images can't be held and sent again, so those go through with a note.
    if (e.attachments !== undefined && e.attachments.length > 0) {
      $.ui.toast(`This chat went cold, so this message rereads about ${size(tokens)} tokens.`)

      return next(e)
    }

    await update($, held, () => ({ text: e.text, idleMs: now - last, tokens }))
    const text = e.text
    $.clock.after(UNSEEN_MS, () => void sendIfUnseen($, text))

    return { drop: 'Usage Meter: this chat went cold. Check the card above.' }
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const beneath = await next(e)
    if (e.props.hasSurvey) return beneath

    const now = await read($, clockNow)
    const last = await read($, lastTurnEnd)
    const meter = await read($, reading)
    const message = await read($, held)
    if (meter === null && message === null) return beneath
    if (message !== null) seenHeld = message.text

    const { Box, Button, Text } = $.ui.resolve(e)
    const parts = []

    if (meter !== null && meter.tokens !== undefined) {
      const percent = meter.percent ?? Math.round((meter.tokens / meter.window) * 100)
      parts.push(
        <Text color={tone(percent)}>
          Chat {percent}% full ({size(meter.tokens)} of {size(meter.window)})
        </Text>,
      )
    }
    for (const limit of meter?.limits ?? []) {
      const percent = Math.round(limit.percentUsed)
      if (limit.kind === 'five_hour') {
        const resets = limit.resetsAt ? localTime(limit.resetsAt) : ''
        parts.push(
          <Text color={tone(percent)}>
            5-hour {percent}% used{resets ? `, resets ${resets}` : ''}
          </Text>,
        )
      } else if (limit.kind === 'seven_day') {
        parts.push(<Text color={tone(percent)}>week {percent}%</Text>)
      } else {
        parts.push(
          <Text color={tone(percent)}>
            {limit.kind.replace(/_/g, ' ')} {percent}%
          </Text>,
        )
      }
    }
    if (e.props.isWorking) {
      parts.push(<Text>warm</Text>)
    } else if (last !== null) {
      const idle = now - last
      const isBig = (meter?.tokens ?? 0) >= COLD_TOKENS
      parts.push(
        idle <= CACHE_MS ? (
          <Text>warm {Math.max(1, Math.ceil((CACHE_MS - idle) / 60_000))}m left</Text>
        ) : (
          <Text color={isBig ? 'warning' : undefined}>cold</Text>
        ),
      )
    }

    return (
      <Box flexDirection="column">
        {beneath}
        {message !== null && (
          <Box flexDirection="column" borderStyle="round" borderColor="warning" paddingX={1}>
            <Text>
              This chat went cold {ago(message.idleMs - CACHE_MS)} ago. Sending makes Claude reread about{' '}
              {size(message.tokens)} tokens.
            </Text>
            <Box flexDirection="row" gap={1}>
              <Button key="send-anyway" label="Send anyway" variant="primary" onPress={() => void sendAnyway($)} />
              <Button key="start-fresh" label="Start fresh" onPress={() => void startFresh($)} />
              <Button key="cancel" label="Cancel" onPress={() => void cancel($)} />
            </Box>
          </Box>
        )}
        {parts.length > 0 && (
          <Text dimColor wrap="truncate-end">
            {parts.flatMap((part, i) => (i === 0 ? [part] : [' · ', part]))}
          </Text>
        )}
      </Box>
    )
  })
}
