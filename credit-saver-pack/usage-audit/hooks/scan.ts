// The audit itself: find the chat files of the last 7 days, read them in
// ranges, and add up where the usage went. No engine in here, so it runs the
// same in the mod, in its test and in a script.
import type { Chat, Leak, Report, Slice } from '../types'

export const WEEK_MS = 7 * 24 * 60 * 60 * 1000
// One read answers at most 4 MiB, so a file is read in ranges under that.
export const CHUNK = 3 * 1024 * 1024
const DAY_MS = 24 * 60 * 60 * 1000
// On a plan the chat stays warm for about an hour after its last answer.
const WARM_MS = 60 * 60 * 1000
const COLD_TOKENS = 20_000
// The first lines of a chat hold its opening message; stop looking after these.
const FIRST_LOOKS = 40
const MAX_DEPTH = 5
const NO_CHATS_INSIDE = new Set(['tool-results', 'memory'])

export const HELPERS = 'Helpers'
export const REREAD = 'Re-reading long chats'
export const THINKING = 'Writing and thinking'
export const BROWSER = 'Browser and screen work'
export const OTHER = 'Everything else'
const CONNECTOR = 'Connector: '

export type Entry = { name: string; kind: 'file' | 'dir' | 'other'; size: number; mtimeMs: number }

export type Disk = {
  list: (path: string) => Promise<readonly Entry[]>
  read: (path: string, offset: number, length: number) => Promise<string>
}

// A chat file, or a helper's file inside a chat's own folder.
export type Found = { path: string; sid: string; isHelper: boolean; size: number; mtimeMs: number }

type Msg = { id: string; at: number; input: number; output: number; cacheRead: number; cacheWrite: number; tool: string; isBig: boolean }

// What one file added up to, kept so a file that has not changed is not read
// again and one that grew is read from where the last read stopped.
export type FileSum = {
  size: number
  mtimeMs: number
  carry: string
  byId: Map<string, Msg>
  msgs: Msg[]
  title: string
  aiTitle: string
  first: string
  looks: number
}

export type Cache = Map<string, FileSum>
export type Part = { file: Found; sum: FileSum }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

async function listOr(disk: Disk, path: string): Promise<readonly Entry[]> {
  try {
    return await disk.list(path)
  } catch {
    return []
  }
}

async function walk(disk: Disk, dir: string, sid: string, since: number, found: Found[], depth: number): Promise<void> {
  const below: string[] = []
  for (const entry of await listOr(disk, dir)) {
    if (entry.kind === 'file') {
      if (entry.name.endsWith('.jsonl') && entry.mtimeMs >= since) {
        found.push({ path: `${dir}/${entry.name}`, sid, isHelper: true, size: entry.size, mtimeMs: entry.mtimeMs })
      }
    } else if (entry.kind === 'dir' && depth < MAX_DEPTH && !NO_CHATS_INSIDE.has(entry.name)) {
      below.push(`${dir}/${entry.name}`)
    }
  }
  await Promise.all(below.map(path => walk(disk, path, sid, since, found, depth + 1)))
}

// Every chat and helper file touched since `since`, chats first.
export async function findFiles(disk: Disk, projects: string, since: number): Promise<Found[]> {
  const found: Found[] = []
  for (const project of await listOr(disk, projects)) {
    if (project.kind !== 'dir') continue
    const dir = `${projects}/${project.name}`
    const sessions: string[] = []
    for (const entry of await listOr(disk, dir)) {
      if (entry.kind === 'file') {
        if (entry.name.endsWith('.jsonl') && entry.mtimeMs >= since) {
          found.push({ path: `${dir}/${entry.name}`, sid: entry.name.slice(0, -6), isHelper: false, size: entry.size, mtimeMs: entry.mtimeMs })
        }
      } else if (entry.kind === 'dir' && !NO_CHATS_INSIDE.has(entry.name)) {
        sessions.push(entry.name)
      }
    }
    for (let i = 0; i < sessions.length; i += 8) {
      await Promise.all(sessions.slice(i, i + 8).map(sid => walk(disk, `${dir}/${sid}`, sid, since, found, 0)))
    }
  }

  return found.sort((a, b) => (a.isHelper === b.isHelper ? (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) : a.isHelper ? 1 : -1))
}

function fresh(): FileSum {
  return { size: 0, mtimeMs: 0, carry: '', byId: new Map(), msgs: [], title: '', aiTitle: '', first: '', looks: 0 }
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()

  return flat.length > max ? `${flat.slice(0, max - 3).trimEnd()}...` : flat
}

// The words the person typed: not a tool's result, not a note the app wrote.
function typedText(content: unknown): string {
  if (typeof content === 'string') return content.trimStart().startsWith('<') ? '' : clip(content, 80)
  if (!Array.isArray(content)) return ''
  for (const block of content) {
    if (isRecord(block) && block.type === 'text' && typeof block.text === 'string' && !block.text.trimStart().startsWith('<')) {
      return clip(block.text, 80)
    }
  }

  return ''
}

// One line of a chat file: a title, the person's first message, or one part
// of an answer with its usage. Any other line is skipped unread.
function takeLine(sum: FileSum, line: string, file: Found): void {
  if (line.length < 30) return
  const isTitle = line.length < 4000 && (line.includes('"custom-title"') || line.includes('"ai-title"'))
  const isAssistant = line.includes('"type":"assistant"') && line.includes('"usage"')
  // A chat the person forked starts with a copy of the first chat's lines,
  // which keep that chat's id: they were typed and paid for there, not here.
  const isFirst =
    !file.isHelper &&
    sum.first === '' &&
    sum.looks < FIRST_LOOKS &&
    line.includes('"type":"user"') &&
    (line.includes(`"sessionId":"${file.sid}"`) || !line.includes('"sessionId":"'))
  if (!isTitle && !isAssistant && !isFirst) return
  let row: unknown
  try {
    row = JSON.parse(line)
  } catch {
    return
  }
  if (!isRecord(row)) return
  const isOwn = typeof row.sessionId !== 'string' || row.sessionId === file.sid

  if (row.type === 'custom-title' || row.type === 'ai-title') {
    if (file.isHelper || !isOwn) return
    if (typeof row.customTitle === 'string' && row.customTitle.trim() !== '') sum.title = clip(row.customTitle, 80)
    if (typeof row.aiTitle === 'string' && row.aiTitle.trim() !== '') sum.aiTitle = clip(row.aiTitle, 80)

    return
  }

  if (row.type === 'user') {
    if (!isFirst || !isOwn || row.isMeta === true || !isRecord(row.message)) return
    sum.looks += 1
    sum.first = typedText(row.message.content)

    return
  }

  if (row.type !== 'assistant' || !isOwn) return
  const message = row.message
  if (!isRecord(message) || !isRecord(message.usage)) return
  // One answer is written as several lines, one per part: the last line has
  // its final count, and the tool it called can sit on any of them.
  const id = typeof message.id === 'string' && message.id !== '' ? message.id : `${file.path}#${sum.msgs.length}`
  let msg = sum.byId.get(id)
  if (msg === undefined) {
    const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : Number.NaN
    const model = typeof message.model === 'string' ? message.model : ''
    msg = { id, at, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tool: '', isBig: /opus|fable/i.test(model) }
    sum.byId.set(id, msg)
    sum.msgs.push(msg)
  }
  const usage = message.usage
  msg.input = num(usage.input_tokens)
  msg.output = num(usage.output_tokens)
  msg.cacheRead = num(usage.cache_read_input_tokens)
  msg.cacheWrite = num(usage.cache_creation_input_tokens)
  if (msg.tool === '' && Array.isArray(message.content)) {
    for (const block of message.content) {
      if (isRecord(block) && block.type === 'tool_use' && typeof block.name === 'string') {
        msg.tool = block.name
        break
      }
    }
  }
}

function isWhole(line: string): boolean {
  try {
    JSON.parse(line)

    return true
  } catch {
    return false
  }
}

// Reads what the cache does not hold yet: nothing for a file that has not
// changed, the new end of one that grew, the whole of any other.
export async function readFile(disk: Disk, file: Found, cache: Cache): Promise<FileSum> {
  const kept = cache.get(file.path)
  if (kept !== undefined && kept.size === file.size && kept.mtimeMs === file.mtimeMs) return kept
  const sum = kept !== undefined && file.size > kept.size ? kept : fresh()
  cache.delete(file.path)
  let offset = sum.size
  while (offset < file.size) {
    const length = Math.min(CHUNK, file.size - offset)
    const data = sum.carry + (await disk.read(file.path, offset, length))
    offset += length
    let from = 0
    for (;;) {
      const end = data.indexOf('\n', from)
      if (end === -1) break
      takeLine(sum, data.slice(from, end), file)
      from = end + 1
    }
    sum.carry = data.slice(from)
  }
  // A last line with no line break yet: whole, or still being written.
  if (sum.carry !== '' && isWhole(sum.carry)) {
    takeLine(sum, sum.carry, file)
    sum.carry = ''
  }
  sum.size = file.size
  sum.mtimeMs = file.mtimeMs
  cache.set(file.path, sum)

  return sum
}

function connectorName(server: string): string {
  const plain = server.replace(/^claude_ai_/, '').replace(/^plugin_[^_]+_/, '')

  return (plain === '' ? server : plain).replace(/[_-]+/g, ' ')
}

export function groupOf(tool: string): string {
  if (tool === '') return THINKING
  if (tool.startsWith('mcp__claude-in-chrome__') || tool.startsWith('mcp__Claude_Browser__') || tool.startsWith('mcp__computer-use__')) {
    return BROWSER
  }
  if (tool.startsWith('mcp__ccd_') || tool.startsWith('mcp__visualize') || tool.startsWith('mcp__terminal')) return "The app's own tools"
  if (tool.startsWith('mcp__')) return `${CONNECTOR}${tool.split('__')[1] ?? ''}`
  if (tool === 'WebSearch' || tool === 'WebFetch') return 'Web research'
  if (['Read', 'Write', 'Edit', 'Glob', 'Grep', 'NotebookEdit'].includes(tool)) return 'File work'
  if (tool === 'Bash') return 'Running commands'
  if (['Agent', 'Task', 'SendMessage', 'Workflow'].includes(tool)) return 'Starting helpers'
  if (tool === 'Skill') return 'Loading skills'

  return OTHER
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

function times(n: number): string {
  return n === 1 ? 'Once' : `${n} times`
}

type Tally = { usage: number; last: number; helpers: number; title: string }

// Adds the files up. Null when nothing in them falls in the last 7 days.
export function summarize(parts: readonly Part[], now: number): Report | null {
  const since = now - WEEK_MS
  const groups = new Map<string, number>()
  const tools = new Map<string, Map<string, number>>()
  const chats = new Map<string, Tally>()
  const seen = new Set<string>()
  let total = 0
  let big = 0
  let messages = 0
  let helpers = 0
  let coldCount = 0
  let coldCost = 0
  const add = (label: string, n: number) => groups.set(label, (groups.get(label) ?? 0) + n)

  // Chats before helpers: an answer both hold (a helper's file opens with the
  // answer that sent it off) is the chat's.
  const ordered = [...parts].sort((a, b) => Number(a.file.isHelper) - Number(b.file.isHelper))
  for (const { file, sum } of ordered) {
    let chat = chats.get(file.sid)
    if (chat === undefined) {
      chat = { usage: 0, last: 0, helpers: 0, title: '' }
      chats.set(file.sid, chat)
    }
    if (!file.isHelper) chat.title = sum.title || sum.aiTitle || sum.first
    let previous = Number.NaN
    let isUsed = false
    for (const msg of sum.msgs) {
      if (Number.isNaN(msg.at)) continue
      if (msg.at < since || seen.has(msg.id)) {
        previous = msg.at
        continue
      }
      seen.add(msg.id)
      messages += 1
      isUsed = true
      const reread = 0.1 * msg.cacheRead
      const written = 2 * msg.cacheWrite
      const rest = msg.input + written + 5 * msg.output
      const usage = reread + rest
      total += usage
      chat.usage += usage
      chat.last = Math.max(chat.last, msg.at)
      if (msg.isBig) big += usage
      if (file.isHelper) {
        add(HELPERS, usage)
      } else {
        add(REREAD, reread)
        const group = groupOf(msg.tool)
        add(group, rest)
        if (group.startsWith(CONNECTOR)) {
          const counts = tools.get(group) ?? new Map<string, number>()
          const tool = msg.tool.split('__').slice(2).join('__')
          counts.set(tool, (counts.get(tool) ?? 0) + 1)
          tools.set(group, counts)
        }
        if (!Number.isNaN(previous) && msg.at - previous > WARM_MS && msg.cacheWrite > COLD_TOKENS) {
          coldCount += 1
          coldCost += written
        }
      }
      previous = msg.at
    }
    if (file.isHelper && isUsed) {
      helpers += 1
      chat.helpers += 1
    }
  }
  if (total <= 0) return null
  const share = (n: number) => (n / total) * 100

  // A connector the app names by a long id reads better by its busiest tool.
  const named = new Map<string, number>()
  for (const [label, n] of groups) {
    let name = label
    if (label.startsWith(CONNECTOR)) {
      const server = label.slice(CONNECTOR.length)
      const busiest = [...(tools.get(label) ?? [])].sort((a, b) => b[1] - a[1])[0]?.[0]
      name = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(server) && busiest !== undefined ? `Connector (${busiest})` : `${CONNECTOR}${connectorName(server)}`
    }
    named.set(name, (named.get(name) ?? 0) + n)
  }

  const slices: Slice[] = []
  let small = 0
  for (const [label, n] of named) {
    if (label !== OTHER && share(n) >= 1) slices.push({ label, share: round1(share(n)) })
    else small += n
  }
  slices.sort((a, b) => b.share - a.share)
  if (share(small) >= 1) slices.push({ label: OTHER, share: round1(share(small)) })

  const of = (label: string) => share(named.get(label) ?? 0)
  const bigShare = share(big)
  const coldShare = share(coldCost)
  const candidates: (Leak & { score: number })[] = []
  if (of(HELPERS) >= 15) {
    candidates.push({
      title: 'Helpers',
      share: of(HELPERS),
      score: of(HELPERS),
      why: `${helpers === 1 ? '1 helper' : `${helpers} helpers`} ran. Each one starts from zero and copies your effort level.`,
      fix: 'Lower the effort before big jobs (/effort medium) and ask Claude for fewer helpers.',
    })
  }
  if (of(REREAD) >= 20) {
    candidates.push({
      title: 'Long chats',
      share: of(REREAD),
      score: of(REREAD),
      why: 'Every new message sends the whole chat again.',
      fix: 'One job per chat. /clear when you switch jobs, /handoff when a chat gets long.',
    })
  }
  if (bigShare >= 70) {
    candidates.push({
      title: 'The biggest model for everything',
      share: bigShare,
      score: bigShare * 0.4,
      why: `${Math.round(bigShare)}% of your usage ran on the biggest model. Most everyday jobs don't need it.`,
      fix: '/model sonnet for the doing. Keep the biggest model for hard thinking, and pick at the start of a chat.',
    })
  }
  if (coldShare >= 3) {
    candidates.push({
      title: 'Cold chats',
      share: coldShare,
      score: coldShare,
      why: `${times(coldCount)} you came back to a big chat after more than an hour, and Claude re-read all of it.`,
      fix: 'Hand off before a break. Usage Meter warns you first.',
    })
  }
  if (of(THINKING) >= 25) {
    candidates.push({
      title: 'Long thinking',
      share: of(THINKING),
      score: of(THINKING),
      why: 'Long answers and long thinking all come out of your limit.',
      fix: 'Lower the effort for quick jobs. Effort Picker suggests the level.',
    })
  }
  for (const [label, n] of named) {
    if (!label.startsWith('Connector') || share(n) < 5) continue
    candidates.push({
      title: label,
      share: share(n),
      score: share(n),
      why: 'Its tools and everything it sends back stay in the chat.',
      fix: "Type /mcp and switch it off in chats that don't need it.",
    })
  }
  if (of(BROWSER) >= 10) {
    candidates.push({
      title: BROWSER,
      share: of(BROWSER),
      score: of(BROWSER),
      why: 'Screenshots and page reads are some of the heaviest things in a chat.',
      fix: 'Give browser jobs their own short chat.',
    })
  }
  const leaks: Leak[] = candidates
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ title, why, fix, share: s }) => ({ title, why, fix, share: round1(s) }))

  const used = [...chats.values()].filter(chat => chat.usage > 0)
  const heaviest: Chat[] = used
    .sort((a, b) => b.usage - a.usage)
    .slice(0, 5)
    .map(chat => ({
      title: chat.title === '' ? 'Untitled chat' : chat.title,
      share: round1(share(chat.usage)),
      daysAgo: Math.max(0, Math.floor((now - chat.last) / DAY_MS)),
      helpers: chat.helpers,
    }))

  return {
    slices,
    leaks,
    chats: heaviest,
    chatCount: used.length,
    helperCount: helpers,
    messageCount: messages,
    bigShare: round1(bigShare),
    coldCount,
    coldShare: round1(coldShare),
    madeAt: now,
  }
}

// The whole audit: find, read (telling `onFile` after each file), add up.
export async function audit(
  disk: Disk,
  projects: string,
  now: number,
  cache: Cache,
  onFile?: (read: number, total: number) => Promise<void>,
): Promise<Report | null> {
  const files = await findFiles(disk, projects, now - WEEK_MS)
  const parts: Part[] = []
  let read = 0
  if (onFile !== undefined) await onFile(0, files.length)
  for (const file of files) {
    const kept = cache.get(file.path)
    const wasKept = kept !== undefined && kept.size === file.size && kept.mtimeMs === file.mtimeMs
    try {
      parts.push({ file, sum: await readFile(disk, file, cache) })
    } catch {
      // A file that went away or can't be read is left out.
      cache.delete(file.path)
    }
    read += 1
    if (onFile !== undefined && (!wasKept || read === files.length)) await onFile(read, files.length)
  }
  const wanted = new Set(files.map(file => file.path))
  for (const path of [...cache.keys()]) if (!wanted.has(path)) cache.delete(path)

  return summarize(parts, now)
}
