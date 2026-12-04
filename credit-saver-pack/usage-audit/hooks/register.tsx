import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Audit, Chat, Report } from '../types'
import { audit as runAudit } from './scan'
import type { Cache, Disk } from './scan'

const PANE = 'usage-audit'
const FOOTER = 'Approximate. Chats on this computer only. Free: nothing is sent to Claude.'

const IDLE: Audit = { phase: 'idle', read: 0, total: 0 }
// Change the tag when the report's fields change: it declines an older one.
const state = atom({ plugin: 'usage-audit', key: 'audit' } as const, IDLE, { shape: 'audit-2' })

// What each chat file added up to, so the second look is quick. The module's
// own: a reload starts it over and the next scan reads the files again.
const cache: Cache = new Map()
let isRunning = false

function trimEnd(path: string): string {
  return path.replace(/[\\/]+$/, '')
}

// Where Claude Code keeps its chats, on a Mac, Linux or Windows.
async function projectsDir($: EngineInterface): Promise<string | undefined> {
  const custom = await $.env.get('CLAUDE_CONFIG_DIR')
  if (custom !== undefined && custom !== '') return `${trimEnd(custom)}/projects`
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))

  return home === undefined || home === '' ? undefined : `${trimEnd(home)}/.claude/projects`
}

async function scan($: EngineInterface): Promise<void> {
  try {
    const projects = await projectsDir($)
    if (projects === undefined) {
      await update($, state, (): Audit => ({ phase: 'error', read: 0, total: 0, problem: "Couldn't find your Claude folder on this computer." }))

      return
    }
    const disk: Disk = {
      list: path => $.fs.list(path),
      read: (path, offset, length) => $.fs.read(path, { offset, length }),
    }
    const now = await $.clock.now()
    let total = 0
    const report = await runAudit(disk, projects, now, cache, async (done, all) => {
      total = all
      await update($, state, (): Audit => ({ phase: 'scanning', read: done, total: all }))
    })
    await update($, state, (): Audit =>
      report === null ? { phase: 'empty', read: total, total } : { phase: 'done', read: total, total, report },
    )
  } catch {
    await update($, state, (): Audit => ({
      phase: 'error',
      read: 0,
      total: 0,
      problem: "Couldn't read your chat files. Press Scan again to retry.",
    }))
  }
}

// The reading runs on a timer of its own, so the command answers at once and
// the pane shows the count going up.
async function begin($: EngineInterface): Promise<void> {
  if (isRunning) return
  isRunning = true
  try {
    await update($, state, (): Audit => ({ phase: 'scanning', read: 0, total: 0 }))
  } catch {
    isRunning = false

    return
  }
  $.clock.after(0, () => {
    void scan($).finally(() => {
      isRunning = false
    })
  })
}

function count(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

function many(n: number, one: string): string {
  return `${count(n)} ${one}${n === 1 ? '' : 's'}`
}

export function percent(share: number): string {
  return share < 0.5 ? '<1%' : `${Math.round(share)}%`
}

export function when(daysAgo: number): string {
  return daysAgo <= 0 ? 'today' : daysAgo === 1 ? 'yesterday' : `${daysAgo} days ago`
}

export function chatNote(chat: Chat): string {
  return chat.helpers > 0 ? `${many(chat.helpers, 'helper')} · ${when(chat.daysAgo)}` : when(chat.daysAgo)
}

export function summaryLine(report: Report): string {
  return `${many(report.chatCount, 'chat')} · ${many(report.helperCount, 'helper')} · ${many(report.messageCount, 'message')}`
}

function leaksHeading(n: number): string {
  return n >= 3 ? 'YOUR TOP 3 LEAKS' : n === 2 ? 'YOUR TOP 2 LEAKS' : n === 1 ? 'YOUR TOP LEAK' : 'YOUR TOP LEAKS'
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(1, max - 3)).trimEnd()}...` : text
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'usage-audit',
      description: 'Where your Claude usage went in the last 7 days, your top 3 leaks and the fix for each',
    })

    return next(e)
  })

  on('command.run', { command: 'usage-audit' }, async $ => {
    const opened = await $.ui.open({ id: PANE, title: 'Usage Audit', focus: true, closeOnEscape: true })
    if (!opened.isPlaced) {
      return { text: 'Usage Audit shows in a pane, and one could not open here. Try it in the Claude desktop app or in Claude Code in the terminal.' }
    }
    await begin($)

    return { text: 'Usage Audit is open. It reads the chat files on this computer, so it uses none of your plan.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const now = await read($, state)
    const columns = Math.max(34, e.props.bodyColumns)
    const again = (label: string) => <Button key="rescan" label={label} variant="primary" onPress={() => begin($)} />
    const title = (
      <Text bold>Usage Audit · last 7 days</Text>
    )
    const footer = (
      <Text dimColor wrap="wrap">
        {FOOTER}
      </Text>
    )

    // A scan another copy of the mod started (before a reload) is not coming back.
    const phase = now.phase === 'scanning' && !isRunning ? 'idle' : now.phase

    if (phase === 'scanning') {
      return (
        <Box flexDirection="column">
          {title}
          <Text>{now.total === 0 ? 'Finding your chats...' : `Reading your chats, ${count(now.read)} of ${count(now.total)}`}</Text>
          <Box marginTop={1}>{footer}</Box>
        </Box>
      )
    }

    if (phase !== 'done' || now.report === undefined) {
      return (
        <Box flexDirection="column">
          {title}
          <Text wrap="wrap">
            {phase === 'empty'
              ? 'No chats in the last 7 days on this computer.'
              : phase === 'error'
                ? (now.problem ?? "Couldn't read your chat files.")
                : 'Press Scan to see where your last 7 days went.'}
          </Text>
          <Box marginTop={1}>{again(phase === 'idle' ? 'Scan' : 'Scan again')}</Box>
          <Box marginTop={1}>{footer}</Box>
        </Box>
      )
    }

    const report = now.report
    const bar = Math.max(8, Math.min(24, columns - 34))
    const label = Math.max(14, Math.min(27, columns - bar - 7))
    const top = Math.max(1, ...report.slices.map(slice => slice.share))
    const isWide = columns >= 64

    return (
      <Box flexDirection="column">
        {title}
        <Text dimColor>{summaryLine(report)}</Text>

        <Box flexDirection="column" marginTop={1}>
          <Text bold>WHERE IT WENT</Text>
          {report.slices.map(slice => (
            <Box key={`slice-${slice.label}`} flexDirection="row" gap={1}>
              <Box width={label}>
                <Text wrap="truncate-end">{slice.label}</Text>
              </Box>
              <Box width={bar}>
                <Text color="suggestion">{'█'.repeat(Math.max(1, Math.round((slice.share / top) * bar)))}</Text>
              </Box>
              <Box width={4} justifyContent="flex-end">
                <Text>{percent(slice.share)}</Text>
              </Box>
            </Box>
          ))}
        </Box>

        <Box flexDirection="column" marginTop={1}>
          <Text bold>{leaksHeading(report.leaks.length)}</Text>
          {report.leaks.length === 0 && <Text dimColor>No big leaks this week.</Text>}
          {report.leaks.map((leak, i) => (
            <Box key={`leak-${i}`} flexDirection="column" marginTop={i === 0 ? 0 : 1}>
              <Text bold color="warning" wrap="wrap">{`${i + 1}. ${leak.title} · ${percent(leak.share)}`}</Text>
              <Text wrap="wrap">{leak.why}</Text>
              <Text color="success" wrap="wrap">{`Fix: ${leak.fix}`}</Text>
            </Box>
          ))}
        </Box>

        <Box flexDirection="column" marginTop={1}>
          <Text bold>HEAVIEST CHATS</Text>
          {report.chats.map((chat, i) => (
            <Box key={`chat-${i}`} flexDirection="row" gap={1}>
              <Box width={4} justifyContent="flex-end">
                <Text>{percent(chat.share)}</Text>
              </Box>
              {isWide ? (
                <Text wrap="truncate-end">{`${cut(chat.title, columns - 8 - chatNote(chat).length)} · ${chatNote(chat)}`}</Text>
              ) : (
                <Box flexDirection="column">
                  <Text wrap="truncate-end">{cut(chat.title, columns - 6)}</Text>
                  <Text dimColor>{chatNote(chat)}</Text>
                </Box>
              )}
            </Box>
          ))}
        </Box>

        <Box marginTop={1}>{again('Scan again')}</Box>
        <Box marginTop={1}>{footer}</Box>
      </Box>
    )
  })
}
