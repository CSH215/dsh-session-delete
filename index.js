/**
 * @local/dsh-session-delete — Host half.
 *
 * Why this exists: the Harness ships archive but no delete, so a session row
 * can never leave the sidebar for good. This plugin moves a session's log
 * directory and its projection-cache file into a trash folder, detaches it from
 * every workspace, and then emits `session/disposed` so the live Session
 * Controller forwards `api-session/removed` and the row disappears without a
 * page reload.
 *
 * The browser half reaches these routes with `fetch()`; every route re-checks
 * the same-origin invariants that dsh-deepseek-usage uses.
 */
import { promises as fsp } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import os from 'node:os'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'

const name = 'dsh-session-delete'
const inject = ['webServer']

const ROUTE_BASE = '/api/dsh-session-delete'
const MAX_BODY_BYTES = 256 * 1024
const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
}

/** Session ids are `session-<uuid>`; anything else is rejected before touching the disk. */
const SESSION_ID_PATTERN = /^session-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

function message(locale) {
  const zh = String(locale || '').toLowerCase().startsWith('zh')
  return zh
    ? {
        method: '不支持的请求方法',
        forbidden: '请求被拒绝（非本地同源请求）',
        badBody: '请求体不是合法的 JSON',
        badBodyTooLarge: '请求体过大',
        badSessionId: '会话 ID 不合法',
        notFound: '会话不存在或已被删除',
        running: '会话正在进行中，无法执行删除！',
        failed: '删除失败',
        moveRunning: '会话正在进行中，请先停止后再移动。',
        moveFailed: '移动失败',
        noWorkspace: '没有可用的目标工作区',
        sameWorkspace: '会话已经在这个工作区里',
        workspaceNotFound: '目标工作区不存在',
        targetExists: '目标工作区里已存在同名会话目录',
        listFailed: '读取回收站失败',
        restoreFailed: '恢复失败',
        purgeFailed: '彻底删除失败',
      }
    : {
        method: 'method not supported',
        forbidden: 'request rejected (not a local same-origin request)',
        badBody: 'request body is not valid JSON',
        badBodyTooLarge: 'request body too large',
        badSessionId: 'invalid session id',
        notFound: 'session not found or already deleted',
        running: 'This session is running and cannot be deleted.',
        failed: 'delete failed',
        moveRunning: 'This session is running; stop it before moving.',
        moveFailed: 'move failed',
        noWorkspace: 'no target workspace is available',
        sameWorkspace: 'the session is already in this workspace',
        workspaceNotFound: 'target workspace not found',
        targetExists: 'target workspace already holds a session directory with this id',
        listFailed: 'failed to read the recycle bin',
        restoreFailed: 'restore failed',
        purgeFailed: 'permanent delete failed',
      }
}

function requestLocale(req) {
  const header = String(req.headers['accept-language'] || '')
  return header
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, { ...JSON_HEADERS, 'content-length': Buffer.byteLength(payload) })
  res.end(payload)
}

function isLocalHost(req, bindHost) {
  const host = String(req.headers.host || '').toLowerCase()
  const authority = host.replace(/:\d+$/, '')
  if (authority === '127.0.0.1' || authority === 'localhost' || authority === '[::1]' || authority === '::1') return true
  if (bindHost !== '' && authority === bindHost.toLowerCase()) return true
  return false
}

/** Same-origin guard: local host, no cross-site fetch, Origin must match Host. */
function isTrustedRequest(req, bindHost) {
  if (!isLocalHost(req, bindHost)) return false
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (typeof origin === 'string' && origin !== '') {
    let originHost
    try {
      originHost = new URL(origin).host.toLowerCase()
    } catch {
      return false
    }
    const host = String(req.headers.host || '').toLowerCase()
    if (originHost !== host) return false
  }
  return true
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('body too large'), { code: 'too-large' }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (raw === '') return resolve({})
      try {
        const parsed = JSON.parse(raw)
        resolve(parsed !== null && typeof parsed === 'object' ? parsed : {})
      } catch {
        reject(Object.assign(new Error('invalid json'), { code: 'invalid-json' }))
      }
    })
    req.on('error', reject)
  })
}

function dshHome() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return path.resolve(fromEnv)
  return path.join(os.homedir(), '.dsh')
}

/**
 * Trash lives beside the installed executable so it follows the app to another
 * drive; `DSH_SESSION_TRASH_DIR` overrides it for tests or relocation.
 */
function trashRoot() {
  const override = process.env.DSH_SESSION_TRASH_DIR
  if (typeof override === 'string' && override.trim() !== '') return path.resolve(override)
  const exeDir = path.dirname(process.execPath)
  return path.join(exeDir, 'session-trash')
}

function entriesRoot() {
  return path.join(trashRoot(), 'entries')
}

function stamp(date) {
  const pad = (n) => String(n).padStart(2, '0')
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  )
}

/** Folder names must stay portable and short; the id suffix keeps them unique. */
function sanitizeTitle(title) {
  const cleaned = String(title || '')
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.slice(0, 60) || 'untitled'
}

function uniqueSuffix() {
  return createHash('sha1').update(`${process.hrtime.bigint()}-${Math.random()}`).digest('hex').slice(0, 6)
}

async function exists(target) {
  try {
    await fsp.stat(target)
    return true
  } catch {
    return false
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Windows keeps a sibling file locked for a few milliseconds after the writer closes it. */
const BUSY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])

async function moveIfPresent(source, destination) {
  if (!(await exists(source))) return false
  await fsp.mkdir(path.dirname(destination), { recursive: true })
  let lastError
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      await fsp.rename(source, destination)
      return true
    } catch (error) {
      lastError = error
      if (error && error.code === 'EXDEV') {
        await fsp.cp(source, destination, { recursive: true })
        await fsp.rm(source, { recursive: true, force: true })
        return true
      }
      if (!error || !BUSY_CODES.has(error.code)) throw error
      await delay(80 * (attempt + 1))
    }
  }
  throw lastError
}

/**
 * A live session writes one last shutdown record while `session/disposed` runs,
 * which can recreate the log directory we just moved away. Poll for a moment so
 * the row cannot come back on the next list pull.
 */
async function removeResidual(target) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (await exists(target)) {
      try {
        await fsp.rm(target, { recursive: true, force: true })
      } catch {
        // retried on the next round
      }
    }
    await delay(120)
  }
}

/** `sessionPersistence.stat` is the only supported way to learn the on-disk log path. */
async function resolveLogPath(ctx, sessionId) {
  const persistence = ctx.get('sessionPersistence')
  if (persistence !== undefined) {
    try {
      const snapshot = await persistence.stat(sessionId)
      const location = snapshot && snapshot.location
      if (location && typeof location.path === 'string' && location.path !== '') return location.path
    } catch {
      // fall through to the disk scan
    }
  }
  const root = path.join(dshHome(), 'sessions')
  let buckets = []
  try {
    buckets = await fsp.readdir(root, { withFileTypes: true })
  } catch {
    return undefined
  }
  for (const bucket of buckets) {
    if (!bucket.isDirectory()) continue
    const candidate = path.join(root, bucket.name, sessionId, 'session.v4.jsonl.zstd')
    if (await exists(candidate)) return candidate
  }
  return undefined
}

function projectionCacheCandidates(sessionId) {
  const base = path.join(dshHome(), 'storages', 'session_projcache', 'sessions')
  return [path.join(base, `${sessionId}.json`), path.join(base, `${sessionId}.json.zstd`)]
}

async function detachFromWorkspaces(ctx, sessionId) {
  const registry = ctx.get('workspaceRegistry')
  if (registry === undefined) return []
  const touched = []
  let workspaces = []
  try {
    workspaces = registry.list()
  } catch {
    workspaces = []
  }
  for (const workspace of workspaces) {
    try {
      await workspace.detachSession(sessionId)
      if (workspace.sessionIds !== undefined && !workspace.sessionIds.includes(sessionId)) touched.push(workspace.id)
    } catch {
      // a workspace that never held this session is not an error
    }
  }
  for (const method of ['unarchiveSession', 'unpinSession']) {
    try {
      const fn = registry[method]
      if (typeof fn === 'function') await fn.call(registry, sessionId)
    } catch {
      // idempotent best effort
    }
  }
  return touched
}

/**
 * Drop a live session from the in-memory store, then tell the world it is gone.
 *
 * The store hands its detach disposer only to whoever entered the session, so a
 * plugin has no supported way to evict someone else's entry. Deleting straight
 * from its id->entry map is what keeps the row from coming back on the next list
 * pull: `list()` reads that map, and the owner's later teardown sees its entry
 * already gone and returns early instead of re-announcing.
 */
function announceRemoval(ctx, sessionId) {
  const store = ctx.get('sessions')
  if (store === undefined) return false
  const session = store.get(sessionId)
  if (session === undefined) return false
  try {
    const entries = store.store
    if (entries !== undefined && typeof entries.get === 'function' && typeof entries.delete === 'function') {
      const entry = entries.get(sessionId)
      if (entry !== undefined && entry.session === session) entries.delete(sessionId)
    }
  } catch {
    // eviction is best effort; the emit below is what the client listens to
  }
  try {
    ctx.emit('session/disposed', session)
    return true
  } catch {
    return false
  }
}

async function readEntryMeta(entryDir) {
  try {
    const raw = await fsp.readFile(path.join(entryDir, 'meta.json'), 'utf8')
    const parsed = JSON.parse(raw)
    return parsed !== null && typeof parsed === 'object' ? parsed : undefined
  } catch {
    return undefined
  }
}

async function listTrash() {
  const root = entriesRoot()
  let dirents = []
  try {
    dirents = await fsp.readdir(root, { withFileTypes: true })
  } catch {
    return []
  }
  const items = []
  for (const dirent of dirents) {
    if (!dirent.isDirectory()) continue
    const dir = path.join(root, dirent.name)
    const meta = await readEntryMeta(dir)
    let bytes = 0
    try {
      const stack = [dir]
      while (stack.length > 0) {
        const current = stack.pop()
        const entries = await fsp.readdir(current, { withFileTypes: true })
        for (const entry of entries) {
          const full = path.join(current, entry.name)
          if (entry.isDirectory()) stack.push(full)
          else if (entry.isFile()) {
            try {
              const stat = await fsp.stat(full)
              bytes += stat.size
            } catch {
              // ignore a file that vanished mid-walk
            }
          }
        }
      }
    } catch {
      bytes = 0
    }
    items.push({
      name: dirent.name,
      sessionId: meta && typeof meta.sessionId === 'string' ? meta.sessionId : undefined,
      title: meta && typeof meta.title === 'string' ? meta.title : undefined,
      deletedAt: meta && typeof meta.deletedAt === 'number' ? meta.deletedAt : undefined,
      logDir: meta && typeof meta.logDir === 'string' ? meta.logDir : undefined,
      hasLog: meta !== undefined && meta.hasLog === true,
      hasCache: meta !== undefined && meta.hasCache === true,
      bytes,
    })
  }
  items.sort((left, right) => (right.deletedAt || 0) - (left.deletedAt || 0))
  return items
}

async function handleDelete(ctx, payload) {
  const sessionId = String(payload.sessionId || '')
  const dictionary = message(requestLocale({ headers: {} }))
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    return { status: 400, body: { ok: false, code: 'invalid-session-id', message: dictionary.badSessionId } }
  }

  const agents = ctx.get('agents')
  const live = agents !== undefined ? agents.get(sessionId) : undefined
  if (live !== undefined && live.status === 'running') {
    return { status: 409, body: { ok: false, code: 'session-running', message: dictionary.running } }
  }

  const logPath = await resolveLogPath(ctx, sessionId)
  if (logPath === undefined) {
    return { status: 404, body: { ok: false, code: 'session-not-found', message: dictionary.notFound } }
  }

  const logDir = path.dirname(logPath)
  const title = typeof payload.displayTitle === 'string' && payload.displayTitle.trim() !== ''
    ? payload.displayTitle.trim()
    : sessionId

  // Order matters. Announcing first closes the live write handle (that is what
  // `session/disposed` does in the persistence backend) and drops the sidebar row
  // before the disk changes; moving a log while the writer still holds it fails
  // with EPERM on Windows. Then move, then sweep whatever the shutdown record
  // recreated at the old path.
  const announced = announceRemoval(ctx, sessionId)
  if (announced) await delay(60)

  const folder = `${stamp(new Date())}_${sanitizeTitle(title)}_${sessionId.replace(/^session-/, '')}_${uniqueSuffix()}`
  const entryDir = path.join(entriesRoot(), folder)
  await fsp.mkdir(entryDir, { recursive: true })

  let movedLog = false
  try {
    movedLog = await moveIfPresent(logDir, path.join(entryDir, 'session'))
  } catch (error) {
    // The move failed, so the log is still authoritative: keep it, drop the
    // half-made entry, and let the browser side report the failure.
    await fsp.rm(entryDir, { recursive: true, force: true })
    return {
      status: 500,
      body: {
        ok: false,
        code: 'move-failed',
        message: error instanceof Error ? error.message : dictionary.failed,
      },
    }
  }
  // A live session writes one last shutdown record while `session/disposed` runs,
  // which can recreate the log directory we just moved away.
  await removeResidual(logDir)
  let movedCache = false
  const cacheName = `session-${sessionId.replace(/^session-/, '')}`
  for (const candidate of projectionCacheCandidates(sessionId)) {
    if (await exists(candidate)) {
      movedCache = (await moveIfPresent(candidate, path.join(entryDir, `${cacheName}${path.extname(candidate)}`))) || movedCache
    }
  }

  const meta = {
    version: 1,
    sessionId,
    title,
    deletedAt: Date.now(),
    logDir,
    hasLog: movedLog,
    hasCache: movedCache,
  }
  await fsp.writeFile(path.join(entryDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8')

  const detachedFrom = await detachFromWorkspaces(ctx, sessionId)

  return {
    status: 200,
    body: { ok: true, entry: folder, meta, detachedFrom, announced },
  }
}

async function handleRestore(ctx, payload) {
  const names = Array.isArray(payload.names) ? payload.names.map(String) : []
  const dictionary = message({})
  const results = []
  for (const entryName of names) {
    if (entryName.includes('..') || entryName.includes('/') || entryName.includes('\\')) {
      results.push({ name: entryName, ok: false, message: dictionary.restoreFailed })
      continue
    }
    const entryDir = path.join(entriesRoot(), entryName)
    const meta = await readEntryMeta(entryDir)
    if (meta === undefined || typeof meta.logDir !== 'string') {
      results.push({ name: entryName, ok: false, message: dictionary.restoreFailed })
      continue
    }
    try {
      const storedLog = path.join(entryDir, 'session')
      if (await exists(storedLog)) {
        if (await exists(meta.logDir)) {
          results.push({ name: entryName, ok: false, message: 'destination exists' })
          continue
        }
        await fsp.mkdir(path.dirname(meta.logDir), { recursive: true })
        await moveIfPresent(storedLog, meta.logDir)
      }
      const cacheDir = path.join(entryDir)
      const cached = (await fsp.readdir(cacheDir)).filter((file) => file.startsWith('session-') && file.endsWith('.json'))
      for (const file of cached) {
        const target = path.join(dshHome(), 'storages', 'session_projcache', 'sessions', file)
        await moveIfPresent(path.join(cacheDir, file), target)
      }
      const registry = ctx.get('workspaceRegistry')
      if (registry !== undefined && typeof meta.workspaceId === 'string') {
        try {
          const workspace = registry.get(meta.workspaceId)
          if (workspace !== undefined) await workspace.attachSession(meta.sessionId)
        } catch {
          // the workspace may have been removed since deletion
        }
      }
      await fsp.rm(entryDir, { recursive: true, force: true })
      results.push({ name: entryName, ok: true })
    } catch (error) {
      results.push({ name: entryName, ok: false, message: error instanceof Error ? error.message : String(error) })
    }
  }
  return { status: 200, body: { ok: true, results } }
}

async function handlePurge(payload) {
  const names = Array.isArray(payload.names) ? payload.names.map(String) : []
  const results = []
  for (const entryName of names) {
    if (entryName.includes('..') || entryName.includes('/') || entryName.includes('\\')) {
      results.push({ name: entryName, ok: false })
      continue
    }
    try {
      await fsp.rm(path.join(entriesRoot(), entryName), { recursive: true, force: true })
      results.push({ name: entryName, ok: true })
    } catch {
      results.push({ name: entryName, ok: false })
    }
  }
  return { status: 200, body: { ok: true, results } }
}

async function handleEmpty() {
  try {
    await fsp.rm(entriesRoot(), { recursive: true, force: true })
    await fsp.mkdir(entriesRoot(), { recursive: true })
  } catch (error) {
    return { status: 500, body: { ok: false, message: error instanceof Error ? error.message : String(error) } }
  }
  return { status: 200, body: { ok: true } }
}

/** Same directory-key derivation as @deepseek-ai/dsh-session-persistence-jsonl. */
function projectKey(cwd) {
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i += 1) {
    const code = cwd.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += '~' + code.toString(16).toUpperCase().padStart(4, '0')
      separatorRun = false
    }
  }
  const slug = readable.replace(/^-+/, '') || 'root'
  return `--${slug.slice(0, 251)}--`
}

/** Byte offset just past the first Zstandard frame (the header frame). */
function firstFrameEnd(buffer) {
  if (buffer.length < 9 || buffer.readUInt32LE(0) !== 0xFD2FB528) {
    throw new Error('session log is not a Zstandard frame')
  }
  let pos = 4
  const descriptor = buffer[pos]
  pos += 1
  const sizeFlag = descriptor >>> 6
  const singleSegment = (descriptor & 0x20) !== 0
  const checksum = (descriptor & 0x04) !== 0
  const dictFlag = descriptor & 3
  const dictBytes = dictFlag === 3 ? 4 : dictFlag
  const sizeBytes = sizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << sizeFlag
  pos += (singleSegment ? 0 : 1) + dictBytes + sizeBytes
  for (;;) {
    const prefix = buffer.readUIntLE(pos, 3)
    pos += 3
    const last = prefix & 1
    const type = (prefix >>> 1) & 3
    const size = prefix >>> 3
    if (type === 3) throw new Error('session log has a reserved block type')
    pos += type === 1 ? 1 : size
    if (last) break
  }
  if (checksum) pos += 4
  return pos
}

function readLogHeaderSync(buffer) {
  const end = firstFrameEnd(buffer)
  const text = zstdDecompressSync(buffer.subarray(0, end)).toString('utf8')
  const newline = text.indexOf('\n')
  const line = newline === -1 ? text : text.slice(0, newline)
  const header = JSON.parse(line)
  if (header === null || typeof header !== 'object' || header.type !== 'session') {
    throw new Error('session log does not start with a session header')
  }
  return { end, header }
}

/** Rewrite only the `cwd` field of the header frame; every other byte stays as it was. */
async function rewriteHeaderCwd(logPath, cwd) {
  const buffer = await fsp.readFile(logPath)
  const { end, header } = readLogHeaderSync(buffer)
  const text = zstdDecompressSync(buffer.subarray(0, end)).toString('utf8')
  const newline = text.indexOf('\n')
  const rest = newline === -1 ? '\n' : text.slice(newline)
  const nextHeader = { ...header, cwd }
  const line = JSON.stringify(nextHeader) + rest
  const frame = zstdCompressSync(Buffer.from(line, 'utf8'))
  const temp = `${logPath}.move-${process.pid}.tmp`
  await fsp.writeFile(temp, Buffer.concat([frame, buffer.subarray(end)]))
  await fsp.rename(temp, logPath)
  return header
}

function listWorkspacesFor(ctx, sessionId) {
  const registry = ctx.get('workspaceRegistry')
  if (registry === undefined) return undefined
  const items = []
  for (const workspace of registry.list()) {
    items.push({
      id: workspace.id,
      title: workspace.title || path.basename(workspace.path || '') || String(workspace.id),
      path: workspace.path,
      current: sessionId !== '' && workspace.sessionIds.includes(sessionId),
    })
  }
  return items
}

async function handleMove(ctx, payload, locale) {
  const dictionary = message(locale)
  const sessionId = String(payload.sessionId || '')
  const targetId = String(payload.targetWorkspaceId || '')
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    return { status: 400, body: { ok: false, code: 'invalid-session-id', message: dictionary.badSessionId } }
  }
  const registry = ctx.get('workspaceRegistry')
  if (registry === undefined) {
    return { status: 503, body: { ok: false, code: 'no-workspace-registry', message: dictionary.noWorkspace } }
  }
  const target = targetId !== '' ? registry.get(targetId) : undefined
  if (target === undefined) {
    return { status: 404, body: { ok: false, code: 'workspace-not-found', message: dictionary.workspaceNotFound } }
  }
  const targetTitle = target.title || path.basename(target.path || '') || targetId
  if (target.sessionIds.includes(sessionId)) {
    return { status: 200, body: { ok: true, already: true, target: { id: target.id, title: targetTitle } } }
  }
  const agents = ctx.get('agents')
  const live = agents !== undefined ? agents.get(sessionId) : undefined
  if (live !== undefined && live.status === 'running') {
    return { status: 409, body: { ok: false, code: 'session-running', message: dictionary.moveRunning } }
  }
  const logPath = await resolveLogPath(ctx, sessionId)
  if (logPath === undefined) {
    return { status: 404, body: { ok: false, code: 'session-not-found', message: dictionary.notFound } }
  }
  const logDir = path.dirname(logPath)
  const targetPath = target.path
  const targetDir = path.join(dshHome(), 'sessions', projectKey(targetPath), sessionId)
  if (path.resolve(logDir).toLowerCase() !== path.resolve(targetDir).toLowerCase() && await exists(targetDir)) {
    return { status: 409, body: { ok: false, code: 'target-exists', message: dictionary.targetExists } }
  }
  // Remember who showed this session before the header changes: the getter
  // filters by header cwd, so after indexing the target the old rows vanish.
  const previousMembers = registry.list().filter((workspace) => workspace.sessionIds.includes(sessionId))

  const originalHeader = readLogHeaderSync(await fsp.readFile(logPath)).header
  const mustRewrite = originalHeader.cwd !== targetPath
  const announced = announceRemoval(ctx, sessionId)
  if (announced) await delay(60)

  // Snapshot the registry's view of this session so a rollback can restore the
  // exact prior state instead of approximating it (raw header cwd is not the
  // same thing as the canonical sessionPaths entry).
  const prior = {
    header: registry.headers instanceof Map ? registry.headers.get(sessionId) : undefined,
    path: registry.sessionPaths instanceof Map ? registry.sessionPaths.get(sessionId) : undefined,
    missing: registry.missingSessionPaths instanceof Set ? registry.missingSessionPaths.has(sessionId) : false,
    invalid: registry.invalidSessionPaths instanceof Map ? registry.invalidSessionPaths.has(sessionId) : false,
    invalidReason: registry.invalidSessionPaths instanceof Map ? registry.invalidSessionPaths.get(sessionId) : undefined,
    targetRaw: Array.isArray(target.record && target.record.sessionIds) ? target.record.sessionIds.includes(sessionId) : undefined,
  }
  let moved = false
  let rewrote = false
  const detachedMembers = []
  let attachedTarget = false
  try {
    if (mustRewrite) {
      await rewriteHeaderCwd(logPath, targetPath)
      rewrote = true
    }
    if (path.resolve(logDir).toLowerCase() !== path.resolve(targetDir).toLowerCase()) {
      await moveIfPresent(logDir, targetDir)
      moved = true
      // A live session writes one last shutdown record while `session/disposed`
      // runs, which can recreate the directory we just moved away. Leaving that
      // behind would resurrect a ghost row from the old projectKey bucket.
      await removeResidual(logDir)
    }
    const newHeader = { ...originalHeader, cwd: targetPath }
    try {
      if (typeof registry.indexHeaders === 'function') await registry.indexHeaders([newHeader])
    } catch {
      // fall through to the direct map update below
    }
    if (registry.headers !== undefined) registry.headers.set(sessionId, newHeader)
    if (registry.sessionPaths !== undefined) registry.sessionPaths.set(sessionId, targetPath)
    if (registry.missingSessionPaths !== undefined) registry.missingSessionPaths.delete(sessionId)
    if (registry.invalidSessionPaths !== undefined) registry.invalidSessionPaths.delete(sessionId)

    for (const workspace of previousMembers) {
      if (workspace.id === target.id) continue
      try {
        await workspace.detachSession(sessionId)
        detachedMembers.push(workspace)
      } catch {
        // a removed member is fine
      }
    }
    await target.attachSession(sessionId)
    attachedTarget = true
    try {
      if (typeof registry.unarchiveSession === 'function') await registry.unarchiveSession(sessionId)
    } catch {
      // archiving is only a view filter
    }
  } catch (error) {
    // Put the files back exactly where they were so a failed move is not data loss.
    const rollbackErrors = []
    try {
      if (moved) await moveIfPresent(targetDir, logDir)
      if (rewrote) await rewriteHeaderCwd(path.join(logDir, path.basename(logPath)), originalHeader.cwd)
    } catch (rollbackError) {
      rollbackErrors.push(`files: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`)
    }
    try {
      if (registry.headers instanceof Map) {
        if (prior.header !== undefined) registry.headers.set(sessionId, prior.header)
        else registry.headers.delete(sessionId)
      }
      if (registry.sessionPaths instanceof Map) {
        if (prior.path !== undefined) registry.sessionPaths.set(sessionId, prior.path)
        else registry.sessionPaths.delete(sessionId)
      }
      if (registry.missingSessionPaths instanceof Set) {
        if (prior.missing) registry.missingSessionPaths.add(sessionId)
        else registry.missingSessionPaths.delete(sessionId)
      }
      if (registry.invalidSessionPaths instanceof Map) {
        if (prior.invalid) registry.invalidSessionPaths.set(sessionId, prior.invalidReason)
        else registry.invalidSessionPaths.delete(sessionId)
      }
    } catch (rollbackError) {
      rollbackErrors.push(`registry: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`)
    }
    for (const workspace of detachedMembers) {
      try {
        await workspace.attachSession(sessionId)
      } catch (rollbackError) {
        rollbackErrors.push(`workspace ${workspace.id}: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`)
      }
    }
    if (attachedTarget && prior.targetRaw === false) {
      try {
        await target.detachSession(sessionId)
      } catch (rollbackError) {
        rollbackErrors.push(`target ${target.id}: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`)
      }
    }
    return {
      status: 500,
      body: {
        ok: false,
        code: 'move-failed',
        message: `${dictionary.moveFailed}: ${error instanceof Error ? error.message : String(error)}`
          + (rollbackErrors.length > 0 ? `; rollback incomplete: ${rollbackErrors.join('; ')}` : ''),
      },
    }
  }
  return { status: 200, body: { ok: true, target: { id: target.id, title: targetTitle } } }
}

function apply(ctx) {
  const bindHost = typeof ctx.webServer?.host === 'string' ? ctx.webServer.host : ''

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: ROUTE_BASE,
        handler: async (req, res) => {
          const dictionary = message(requestLocale(req))
          const url = new URL(String(req.url || '/'), 'http://localhost')
          const route = url.pathname.slice(ROUTE_BASE.length) || '/'
          if (!isTrustedRequest(req, bindHost)) {
            return sendJson(res, 403, { ok: false, code: 'forbidden', message: dictionary.forbidden })
          }

          if (route === '/list' && (req.method === 'GET' || req.method === 'HEAD')) {
            try {
              return sendJson(res, 200, { ok: true, items: await listTrash(), root: trashRoot() })
            } catch (error) {
              return sendJson(res, 500, { ok: false, message: error instanceof Error ? error.message : dictionary.listFailed })
            }
          }

          if (route === '/workspaces' && (req.method === 'GET' || req.method === 'HEAD')) {
            const sessionId = String(url.searchParams.get('sessionId') || '')
            const items = listWorkspacesFor(ctx, SESSION_ID_PATTERN.test(sessionId) ? sessionId : '')
            if (items === undefined) return sendJson(res, 503, { ok: false, code: 'no-workspace-registry', message: dictionary.noWorkspace })
            return sendJson(res, 200, { ok: true, items })
          }

          if (req.method !== 'POST') {
            return sendJson(res, 405, { ok: false, code: 'method', message: dictionary.method })
          }

          let payload
          try {
            payload = await readBody(req)
          } catch (error) {
            const code = error && error.code === 'too-large' ? 'body-too-large' : 'invalid-json'
            const text = code === 'body-too-large' ? dictionary.badBodyTooLarge : dictionary.badBody
            return sendJson(res, 400, { ok: false, code, message: text })
          }

          try {
            let outcome
            if (route === '/delete') outcome = await handleDelete(ctx, payload)
            else if (route === '/move') outcome = await handleMove(ctx, payload, requestLocale(req))
            else if (route === '/restore') outcome = await handleRestore(ctx, payload)
            else if (route === '/purge') outcome = await handlePurge(payload)
            else if (route === '/empty') outcome = await handleEmpty()
            else return sendJson(res, 404, { ok: false, code: 'not-found', message: 'unknown route' })
            return sendJson(res, outcome.status, outcome.body)
          } catch (error) {
            return sendJson(res, 500, {
              ok: false,
              code: 'internal',
              message: error instanceof Error ? error.message : dictionary.failed,
            })
          }
        },
      }),
    'dsh-session-delete: recycle-bin routes',
  )

  ctx.effect(() => {
    const root = entriesRoot()
    return () => {
      void root
    }
  }, 'dsh-session-delete: trash root')
}

export { name, inject, apply, trashRoot, entriesRoot, projectKey, rewriteHeaderCwd, readLogHeaderSync, handleMove }
