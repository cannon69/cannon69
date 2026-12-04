import { atom, read, update } from 'claude-code'
import type { EngineInterface, PromptOrigin, Register } from 'claude-code'

import type { Choice, Level, Mode, Pick, Tip, Waiting } from '../types'

// Lowest to highest, the engine's own order.
const LEVELS: readonly Level[] = ['low', 'medium', 'high', 'xhigh', 'max']

// A pick waits this long for its turn, unless the turn carries the same text
// (a message queued behind a running turn, matched by its words).
const PICK_MS = 15_000
const KEEP_MS = 10 * 60_000

const pending = atom({ plugin: 'effort-picker', key: 'pending' } as const, [])
const current = atom({ plugin: 'effort-picker', key: 'current' } as const, null)

// Ben's four questions, stop at the first yes, with his order changed: a short
// message can still cost a client, so the costly checks come before "simple".
// Anything written in your own voice is judgment work, so it runs high.
const KEEP = /^(yes|yep|yeah|ok(ay)?|sure|go( ahead)?|do it|do that|sounds good|perfect|great|thanks|thank you|cool|nice|next|continue|keep going|go on|[1-9]|[a-d]|option [a-z0-9])[.! ]*$/i

const ALL_OUT =
  /\b(security (audit|review)|audit (the |my )?(security|code ?base|code)|go all out|max effort|best (you can|possible)|no matter how long|leave no stone)\b/i

const WALK_AWAY =
  /\b(overnight|while i('| a)?m (asleep|sleeping|away|out|gone|offline)|while i sleep|i('ll| will) be back|walk(ing)? away|end[- ]to[- ]end|start to finish|don'?t stop until|without (stopping|asking me|checking in)|on your own|autonomous(ly)?|take your time|(edit|cut) (the|this) (whole |full )?(video|clip|footage)|whole (video|site|app|funnel|course)|from scratch)\b/i

// Words he publishes count as his voice only when he asks for them written or
// changed: "where is the welcome email ID?" is a lookup, not copy.
const VOICE_THING =
  /\b(script|hooks?|titles?|thumbnails?|emails?|newsletter|captions?|carousel|linkedin( post)?|community post|(the|this|that|sales|ad|page|site) copy|description|headlines?|landing page|sales page)\b/i
const VOICE_ASK =
  /\b(write|draft|rewrite|redo|edit|polish|tighten|punch up|improve|fix|change|give me|come up with|make|create)\b/i
const IN_MY_VOICE = /\b(in my voice|sound like me)\b/i

const COSTLY: readonly [RegExp, string][] = [
  [/(\$\s?\d|\b(price|pricing|prices|invoices?|refunds?|payments?|billing|charges?|stripe|revenue|budget|tax(es)?)\b)/i, 'a mistake could cost you money'],
  [/\b(clients?|sponsors?|contracts?|deals?|customers?|members|subscribers|my list)\b/i, 'a client or your audience will see it'],
  [/\b(send|publish|schedule|go live|launch|deploy|production)\b/i, 'it goes out to people'],
  [/\b(should (i|we)|decide|decision|which (one|is better)|is it worth|pros and cons|strategy|delete)\b/i, "it's hard to undo"],
  [
    /\b(bugs?|broken|crash(es|ed|ing)?|errors?|fail(s|ed|ing)?|not working|(does|is)n'?t working|debug|security|passwords?)\b/i,
    'something is broken, so it should prove the fix',
  ],
]

const QUESTION = /^(what|where|when|who|which|is|are|was|were|does|do|did|can|could|how (many|much|long))\b/i
const SMALL =
  /\b(typo|rename|reword|shorter|longer|bold|capitali[sz]e|swap|spacing|tweak|small change|quick (one|question|change|fix)|brainstorm|ideas?|sketch|another (one|version|option)|try again|one more)\b/i

export function pickFor(text: string): Pick | null {
  const said = text.trim()
  if (said === '' || KEEP.test(said)) return null
  if (ALL_OUT.test(said)) return { level: 'max', why: 'a long, hard job, done properly' }
  if (WALK_AWAY.test(said)) return { level: 'xhigh', why: "a long job you're handing off" }
  if (IN_MY_VOICE.test(said) || (VOICE_THING.test(said) && VOICE_ASK.test(said))) {
    return { level: 'high', why: "it's in your voice" }
  }
  for (const [pattern, why] of COSTLY) {
    if (pattern.test(said)) return { level: 'high', why }
  }
  const isShort = said.length <= 160
  if ((isShort && (QUESTION.test(said) || said.endsWith('?'))) || (said.length <= 300 && SMALL.test(said))) {
    return { level: 'low', why: 'a quick back-and-forth' }
  }

  return null
}

function isPersonsOwn(origin: PromptOrigin) {
  return origin.kind === 'composer' || origin.kind === 'bridge' || (origin.kind === 'plugin' && origin.asUser === true)
}

function asLevel(effort: unknown): Level | undefined {
  return typeof effort === 'string' && (LEVELS as readonly string[]).includes(effort) ? (effort as Level) : undefined
}

function rank(level: Level) {
  return LEVELS.indexOf(level)
}

async function modeOf($: EngineInterface): Promise<Mode> {
  const mode = await $.store.get('mode')

  return mode === 'auto' || mode === 'off' ? mode : 'tip'
}

// The model is only ever suggested: a switch mid-chat makes Claude reread the
// whole chat on the new model, so a step down is offered on a fresh chat alone.
function tipFor(level: Level, model: string, isFresh: boolean): Tip | null {
  const name = model.toLowerCase()
  const isBig = name.includes('opus') || name.includes('fable')
  const isSmall = name.includes('sonnet') || name.includes('haiku')
  if (level === 'low' && isFresh && isBig) {
    return { label: 'Switch to Sonnet', command: '/model sonnet', note: 'Sonnet handles quick back-and-forth fine, for less of your plan.' }
  }
  if (rank(level) >= rank('xhigh') && isSmall) {
    return { label: 'Switch to Opus', command: '/model opus', note: 'A long, hard job goes better on Opus.' }
  }
  if (level === 'max' && isFresh && name.includes('opus')) {
    return { label: 'Switch to Fable', command: '/model fable', note: 'Fable goes furthest on long jobs, and costs the most.' }
  }

  return null
}

function sameWaiting(a: Waiting, b: Waiting) {
  return a.at === b.at && a.text === b.text
}

async function step($: EngineInterface, by: number) {
  await update($, current, choice => {
    if (choice === null) return null
    const level = LEVELS[Math.min(LEVELS.length - 1, Math.max(0, rank(choice.level) + by))] ?? choice.level

    return { ...choice, level, why: 'your call', isApplied: true }
  })
}

async function switchModel($: EngineInterface, tip: Tip) {
  await update($, current, choice => (choice === null ? null : { ...choice, tip: null }))
  await $.prompt.fill({ text: tip.command })
  $.ui.toast('Press Enter to switch. It counts from your next message.')
}

function lineFor(choice: Choice & { from: Level }) {
  if (!choice.isApplied) return `Effort ${choice.level} would fit this message (you're on ${choice.from}): ${choice.why}.`
  const way = rank(choice.level) > rank(choice.from) ? 'up' : 'down'

  return `Effort ${choice.level} for this message, ${way} from ${choice.from}: ${choice.why}.`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'effort-picker',
      description: 'Effort Picker: tip only suggests the effort (the default), auto sets it for you, off stops it',
      argumentHint: '[auto|tip|off]',
    })

    return next(e)
  })

  on('command.run', { command: 'effort-picker' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    const was = await modeOf($)
    const mode: Mode =
      arg === 'auto' ? 'auto' : arg === 'tip' || arg === 'on' ? 'tip' : arg === 'off' ? 'off' : was === 'off' ? 'tip' : 'off'
    await $.store.set('mode', mode)
    if (mode === 'off') await update($, current, () => null)
    const text = {
      auto: 'Effort Picker is on. It sets the effort for each message you send, for that message only.',
      tip: 'Effort Picker only suggests now. Press the button above the prompt to use its pick.',
      off: 'Effort Picker is off. Type /effort-picker to turn it back on.',
    }[mode]

    return { text }
  })

  on('prompt.submit', async ($, e, next) => {
    const skips =
      !isPersonsOwn(e.origin) ||
      e.isMeta === true ||
      e.command !== undefined ||
      e.turnId !== undefined ||
      /^\s*go:/i.test(e.text)
    if (skips || (await modeOf($)) === 'off') return next(e)

    const waiting: Waiting = { text: e.text, at: await $.clock.now(), pick: pickFor(e.text) }
    await update($, pending, list => [...list.slice(-4), waiting])
    const result = await next(e)
    // A message another mod held never starts a turn: its pick goes too.
    if (result.drop !== undefined) await update($, pending, list => list.filter(one => !sameWaiting(one, waiting)))

    return result
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)

    const now = await $.clock.now()
    const list = await read($, pending)
    const match = list.find(one => one.text === e.text) ?? list.filter(one => now - one.at <= PICK_MS).at(-1)
    await update($, pending, all => all.filter(one => (match === undefined || !sameWaiting(one, match)) && now - one.at <= KEEP_MS))

    const mode = await modeOf($)
    const pick = match?.pick ?? null
    await update($, current, () =>
      pick === null || mode === 'off'
        ? null
        : { ...pick, turnId: e.turnId, mode, tip: null, isApplied: false, isHidden: false, isDone: false },
    )

    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const choice = e.agentId === undefined ? await read($, current) : null
    const from = asLevel(e.effort)
    if (choice === null || choice.turnId !== e.turnId || from === undefined) return yield* next(e)

    if (choice.from === undefined) {
      // A level he raised to xhigh or max himself is never lowered.
      if (rank(from) >= rank('xhigh') && rank(choice.level) < rank(from)) {
        await update($, current, () => null)

        return yield* next(e)
      }
      const isFresh = e.index === 0 && e.messageCount <= 2
      await update($, current, now =>
        now === null || now.turnId !== e.turnId
          ? now
          : { ...now, from, model: e.model, tip: tipFor(now.level, e.model, isFresh), isApplied: now.mode === 'auto' },
      )
    }

    const now = await read($, current)
    if (now !== null && now.turnId === e.turnId && now.isApplied && now.level !== from) {
      return yield* next({ ...e, effort: now.level })
    }

    return yield* next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      await update($, current, choice => (choice !== null && choice.turnId === e.turnId ? { ...choice, isDone: true } : choice))
    }

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const beneath = await next(e)
    if (e.props.hasSurvey) return beneath

    const choice = await read($, current)
    if (choice === null || choice.isHidden || choice.from === undefined) return beneath
    const isChange = choice.level !== choice.from
    if (!isChange && choice.tip === null) return beneath

    const { Box, Button, Text } = $.ui.resolve(e)
    const isLive = e.props.isWorking && !choice.isDone
    const tip = choice.tip
    const hide = () => void update($, current, now => (now === null ? null : { ...now, isHidden: true }))

    return (
      <Box flexDirection="column">
        {beneath}
        {isChange && (
          <Box flexDirection="row" gap={1}>
            <Text dimColor={choice.isDone}>{lineFor({ ...choice, from: choice.from })}</Text>
            {isLive && choice.isApplied && (
              <Button key="lower" label="Lower" onPress={() => void step($, -1)} />
            )}
            {isLive && choice.isApplied && (
              <Button key="higher" label="Higher" onPress={() => void step($, 1)} />
            )}
            {isLive && !choice.isApplied && (
              <Button
                key="use"
                label={`Use ${choice.level}`}
                variant="primary"
                onPress={() => void update($, current, now => (now === null ? null : { ...now, isApplied: true }))}
              />
            )}
            <Button key="hide" label="Hide" onPress={hide} />
          </Box>
        )}
        {tip !== null && (
          <Box flexDirection="row" gap={1}>
            <Text dimColor>{tip.note}</Text>
            <Button key="switch-model" label={tip.label} onPress={() => void switchModel($, tip)} />
          </Box>
        )}
      </Box>
    )
  })
}
