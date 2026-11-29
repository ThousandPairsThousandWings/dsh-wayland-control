#!/usr/bin/env node
/**
 * desktop-control MCP server (stdio) for this CachyOS / niri (Wayland) box.
 *
 * Tools: screenshot, list_windows, focus_window, close_window, launch_app,
 *        list_workspaces, focus_workspace, pointer_move, click, scroll,
 *        drag, type_text, press_key, screen_info.
 *
 * Everything is local: grim for capture, wtype for keyboard (virtual-keyboard
 * protocol), niri-pointer for pointer (zwlr_virtual_pointer), niri IPC for
 * windows/workspaces/launch. No network, no shell interpolation.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomBytes } from 'node:crypto'
import os, { tmpdir } from 'node:os'
import fsSync from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs/promises'

const execFileP = promisify(execFile)
const HERE = dirname(fileURLToPath(import.meta.url))

/* The MCP child inherits the host env; recover the session vars if a launcher
   dropped them, so grim/wtype/niri always reach the running compositor. */
if (!process.env.XDG_RUNTIME_DIR) {
  try {
    const uid = typeof process.getuid === 'function' ? process.getuid() : os.userInfo().uid
    process.env.XDG_RUNTIME_DIR = `/run/user/${uid}`
  } catch { /* keep unset */ }
}
if (!process.env.WAYLAND_DISPLAY) {
  try {
    const dir = process.env.XDG_RUNTIME_DIR || ''
    const entry = fsSync.readdirSync(dir).find((n) => n.startsWith('wayland-') && !n.endsWith('.lock'))
    if (entry) process.env.WAYLAND_DISPLAY = entry
  } catch { /* keep unset */ }
}
const GRIM = process.env.DC_GRIM || 'grim'
const NIRI = process.env.DC_NIRI || 'niri'
const MAGICK = process.env.DC_MAGICK || 'magick'
const WTYPE = join(HERE, 'bin', 'wtype')
const POINTER = join(HERE, 'bin', 'niri-pointer')

let extent = null // { width, height } cached screen size in pixels

function tmpPath(ext) {
  return join(tmpdir(), 'dc-' + randomBytes(6).toString('hex') + '.' + ext)
}

function pngSize(buf) {
  if (buf.length < 24 || buf[0] !== 0x89 || buf[1] !== 0x50) return null
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

async function grabScreen() {
  const file = tmpPath('png')
  await execFileP(GRIM, [file], { timeout: 20000, maxBuffer: 1024 * 1024 })
  const buf = await fs.readFile(file)
  await fs.unlink(file).catch(() => {})
  const size = pngSize(buf)
  if (!size) throw new Error('grim returned an unexpected image')
  extent = size
  return { buf, size }
}

async function ensureExtent() {
  if (extent) return extent
  const { size } = await grabScreen()
  return size
}

async function run(program, args, opts = {}) {
  const { stdout } = await execFileP(program, args, {
    timeout: opts.timeout || 20000,
    maxBuffer: 16 * 1024 * 1024,
    encoding: 'utf8',
  })
  return stdout
}

async function niriJson(sub) {
  const out = await run(NIRI, ['msg', '--json', sub])
  return JSON.parse(out)
}

async function niriAction(args) {
  return run(NIRI, ['msg', 'action', ...args])
}

const BUTTONS = new Set(['left', 'right', 'middle'])

function buttonArg(v) {
  const b = v == null ? 'left' : String(v).toLowerCase()
  if (!BUTTONS.has(b)) throw new Error(`unknown button "${v}" (left|right|middle)`)
  return b
}

async function pointer(args) {
  const ext = await ensureExtent()
  return run(POINTER, [...args, '--extent', String(ext.width), String(ext.height)], { timeout: 15000 })
}

async function capture({ region, max_width } = {}) {
  let buf
  if (region) {
    const file = tmpPath('png')
    await execFileP(GRIM, ['-g', String(region), file], { timeout: 20000 })
    buf = await fs.readFile(file)
    await fs.unlink(file).catch(() => {})
  } else {
    buf = (await grabScreen()).buf
  }
  let size = pngSize(buf)
  if (!size) throw new Error('capture produced an unexpected image')
  const limit = max_width === 0 ? 0 : (typeof max_width === 'number' && max_width > 0 ? max_width : 1600)
  if (limit && size.width > limit) {
    const src = tmpPath('png')
    const dst = tmpPath('png')
    await fs.writeFile(src, buf)
    try {
      await execFileP(MAGICK, [src, '-resize', `${limit}x`, dst], { timeout: 20000 })
      buf = await fs.readFile(dst)
      size = pngSize(buf) || size
    } finally {
      await fs.unlink(src).catch(() => {})
      await fs.unlink(dst).catch(() => {})
    }
  }
  return { buf, size }
}

function ok(text) {
  return { content: [{ type: 'text', text }] }
}

function fail(message) {
  return { content: [{ type: 'text', text: 'error: ' + String(message) }], isError: true }
}

/* The user's switch, written by the host half. Closed on every DSH start;
   while closed the MCP server refuses every tool call. */
const GATE_FILE = process.env.WAYLAND_CONTROL_GATE
  || join(process.env.DSH_HOME || join(os.homedir(), '.dsh'), 'wayland-control', 'gate.json')

function gateOpen() {
  try {
    const raw = JSON.parse(fsSync.readFileSync(GATE_FILE, 'utf8'))
    return raw && raw.enabled === true
  } catch {
    return false
  }
}

const tools = [
  {
    name: 'screenshot',
    description:
      'Capture the screen as a PNG image. Returns the image plus its pixel size; coordinates you pass to click/pointer_move/drag are in full-screen pixel space (the same space as this image when no region is given). Optional region "x,y WxH" captures part of the screen; max_width downscales for readability (0 = native).',
    inputSchema: {
      type: 'object',
      properties: {
        region: { type: 'string', description: 'Optional grim geometry, e.g. "0,0 1280x800"' },
        max_width: { type: 'number', description: 'Max image width, default 1600, 0 for native' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'screen_info',
    description: 'Report the current display size, Wayland session and compositor version used for coordinate mapping.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_windows',
    description: 'List open windows: id, app_id, title, workspace, focused flag, and tile geometry. IDs are used by focus_window/close_window.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'focus_window',
    description: 'Focus a window by numeric id, or by a case-insensitive substring of app_id or title.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'Window id from list_windows' },
        match: { type: 'string', description: 'Substring of app_id or title (used when id is absent)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'close_window',
    description: 'Ask a window to close (by id or match string; defaults to the focused window). Sends the compositor close request; unsaved work in that app is not preserved.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number' },
        match: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'launch_app',
    description: 'Launch a program on the desktop (through the compositor, detached). E.g. command "foot", args ["-e","htop"]. This executes the given program: only use commands the user asked for.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        args: { type: 'array', items: { type: 'string' } },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_workspaces',
    description: 'List niri workspaces with id, index, name, output and whether active/focused.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'focus_workspace',
    description: 'Switch to a workspace by numeric id.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'number' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'pointer_move',
    description: 'Move the mouse pointer. Absolute x/y (pixels, same space as screenshots) or relative dx/dy.',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
        dx: { type: 'number' },
        dy: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'click',
    description: 'Click the mouse. Give x/y to move there first (screenshot pixel space); button left|right|middle; count for double-click etc.',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
        button: { type: 'string', enum: ['left', 'right', 'middle'] },
        count: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'scroll',
    description: 'Scroll the wheel at the current pointer position. steps > 0 scrolls down (or right with horizontal=true).',
    inputSchema: {
      type: 'object',
      properties: {
        steps: { type: 'number' },
        horizontal: { type: 'boolean' },
      },
      required: ['steps'],
      additionalProperties: false,
    },
  },
  {
    name: 'drag',
    description: 'Press the mouse at x1/y1, drag to x2/y2, release. Useful for selecting text, moving sliders or window contents.',
    inputSchema: {
      type: 'object',
      properties: {
        x1: { type: 'number' },
        y1: { type: 'number' },
        x2: { type: 'number' },
        y2: { type: 'number' },
        button: { type: 'string', enum: ['left', 'right', 'middle'] },
      },
      required: ['x1', 'y1', 'x2', 'y2'],
      additionalProperties: false,
    },
  },
  {
    name: 'type_text',
    description: 'Type text into the focused window using the virtual keyboard. Supports arbitrary UTF-8 text (sent through the compositor keymap).',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'press_key',
    description:
      'Press one keysym (e.g. Return, Escape, Tab, BackSpace, Left, Right, Up, Down, Home, End, Page_Up, Page_Down, F1..F12, space, a) optionally with modifiers (ctrl, shift, alt, logo).',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        modifiers: { type: 'array', items: { type: 'string' } },
      },
      required: ['key'],
      additionalProperties: false,
    },
  },
]

const MODS = new Set(['ctrl', 'shift', 'alt', 'logo', 'altgr'])

async function call(name, args = {}) {
  if (!gateOpen()) {
    return fail(
      '电脑控制开关是关闭的。请让用户在 DSH → 设置 →「桌面控制」里打开开关，再重试；' +
        '在开关打开之前，这个 MCP 不会截屏、点击、输入或启动任何程序。',
    )
  }
  switch (name) {
    case 'screenshot': {
      const { buf, size } = await capture(args)
      return {
        content: [
          {
            type: 'text',
            text: `screen capture ${size.width}x${size.height} (coordinates are full-screen pixels)`,
          },
          { type: 'image', data: buf.toString('base64'), mimeType: 'image/png' },
        ],
      }
    }
    case 'screen_info': {
      const ext = await ensureExtent()
      const version = (await run(NIRI, ['msg', 'version'])).trim()
      const env = {
        wayland: process.env.WAYLAND_DISPLAY || null,
        session: process.env.XDG_SESSION_TYPE || null,
        desktop: process.env.XDG_CURRENT_DESKTOP || null,
        size: `${ext.width}x${ext.height}`,
        compositor: version.split('\n')[0] || version,
      }
      return ok(JSON.stringify(env, null, 2))
    }
    case 'list_windows': {
      const list = await niriJson('windows')
      const slim = list.map((w) => ({
        id: w.id,
        app_id: w.app_id,
        title: w.title,
        workspace: w.workspace_id,
        focused: w.is_focused,
        floating: w.is_floating,
        tile: w.layout && w.layout.tile_size,
      }))
      return ok(JSON.stringify(slim, null, 2))
    }
    case 'focus_window': {
      let id = args.id
      if (id == null) {
        if (!args.match) throw new Error('pass id or match')
        const list = await niriJson('windows')
        const needle = String(args.match).toLowerCase()
        const hit = list.find(
          (w) => String(w.app_id || '').toLowerCase().includes(needle) || String(w.title || '').toLowerCase().includes(needle),
        )
        if (!hit) throw new Error(`no window matching "${args.match}"`)
        id = hit.id
      }
      await niriAction(['focus-window', '--id', String(id)])
      return ok(`focused window ${id}`)
    }
    case 'close_window': {
      let id = args.id
      if (id == null && args.match) {
        const list = await niriJson('windows')
        const needle = String(args.match).toLowerCase()
        const hit = list.find(
          (w) => String(w.app_id || '').toLowerCase().includes(needle) || String(w.title || '').toLowerCase().includes(needle),
        )
        if (!hit) throw new Error(`no window matching "${args.match}"`)
        id = hit.id
      }
      if (id != null) {
        await niriAction(['focus-window', '--id', String(id)])
      }
      await niriAction(['close-window'])
      return ok('close request sent')
    }
    case 'launch_app': {
      if (!args.command) throw new Error('command is required')
      const list = [String(args.command), ...(Array.isArray(args.args) ? args.args.map(String) : [])]
      await niriAction(['spawn', '--', ...list])
      return ok('spawned ' + list.join(' '))
    }
    case 'list_workspaces': {
      const list = await niriJson('workspaces')
      const slim = list.map((w) => ({
        id: w.id,
        idx: w.idx,
        name: w.name,
        output: w.output,
        active: w.is_active,
        focused: w.is_focused,
      }))
      return ok(JSON.stringify(slim, null, 2))
    }
    case 'focus_workspace': {
      if (args.id == null) throw new Error('id is required')
      await niriAction(['focus-workspace', String(args.id)])
      return ok('focused workspace ' + args.id)
    }
    case 'pointer_move': {
      if (args.dx != null || args.dy != null) {
        await pointer(['move-rel', String(args.dx || 0), String(args.dy || 0)])
      } else if (args.x != null && args.y != null) {
        await pointer(['move', String(Math.round(args.x)), String(Math.round(args.y))])
      } else {
        throw new Error('pass x/y or dx/dy')
      }
      return ok('pointer moved')
    }
    case 'click': {
      const btn = buttonArg(args.button)
      const count = Math.max(1, Math.min(3, Math.round(args.count || 1)))
      for (let i = 0; i < count; i++) {
        if (args.x != null && args.y != null) {
          await pointer(['click-at', String(Math.round(args.x)), String(Math.round(args.y)), btn])
        } else {
          await pointer(['click', btn])
        }
        if (i + 1 < count) await new Promise((r) => setTimeout(r, 60))
      }
      return ok(`clicked ${btn}${count > 1 ? ' x' + count : ''}`)
    }
    case 'scroll': {
      const steps = Number(args.steps)
      if (!Number.isFinite(steps) || steps === 0) throw new Error('steps must be a non-zero number')
      await pointer(['scroll', String(steps), ...(args.horizontal ? ['--h'] : [])])
      return ok('scrolled ' + steps)
    }
    case 'drag': {
      await pointer([
        'drag',
        String(Math.round(args.x1)), String(Math.round(args.y1)),
        String(Math.round(args.x2)), String(Math.round(args.y2)),
        buttonArg(args.button),
      ])
      return ok('drag done')
    }
    case 'type_text': {
      if (typeof args.text !== 'string') throw new Error('text is required')
      await run(WTYPE, ['--', args.text], { timeout: 30000 })
      return ok(`typed ${args.text.length} characters`)
    }
    case 'press_key': {
      if (!args.key) throw new Error('key is required')
      const mods = Array.isArray(args.modifiers) ? args.modifiers.map((m) => String(m).toLowerCase()) : []
      for (const m of mods) if (!MODS.has(m)) throw new Error(`unsupported modifier "${m}"`)
      const argv = []
      for (const m of mods) argv.push('-M', m)
      argv.push('-k', String(args.key))
      for (const m of [...mods].reverse()) argv.push('-m', m)
      await run(WTYPE, argv)
      return ok('pressed ' + (mods.length ? mods.join('+') + '+' : '') + args.key)
    }
    default:
      throw new Error('unknown tool ' + name)
  }
}

/* ---------------------------- MCP stdio loop ---------------------------- */

let queue = Promise.resolve()
let buffer = ''

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result })
}

function replyError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } })
}

async function handle(msg) {
  if (!msg || msg.jsonrpc !== '2.0') return
  const { id, method, params } = msg
  const isNotification = id === undefined || id === null

  if (method === 'initialize') {
    const requested = params && typeof params.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05'
    reply(id, {
      protocolVersion: requested,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'desktop-control', version: '1.0.0' },
    })
    return
  }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return
  if (method === 'ping') {
    if (!isNotification) reply(id, {})
    return
  }
  if (method === 'tools/list') {
    reply(id, { tools })
    return
  }
  if (method === 'tools/call') {
    try {
      const result = await call(params && params.name, (params && params.arguments) || {})
      reply(id, result)
    } catch (err) {
      reply(id, fail(err && err.message ? err.message : err))
    }
    return
  }
  if (!isNotification) replyError(id, -32601, 'method not found: ' + String(method))
}

function feed(line) {
  const text = line.trim()
  if (!text) return
  let msg
  try {
    msg = JSON.parse(text)
  } catch {
    return
  }
  const batch = Array.isArray(msg) ? msg : [msg]
  queue = queue.then(async () => {
    for (const m of batch) await handle(m)
  })
}

process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let idx
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx)
    buffer = buffer.slice(idx + 1)
    feed(line)
  }
})
process.stdin.on('end', () => {
  if (buffer.trim()) feed(buffer)
  queue.then(() => process.exit(0))
})
process.stdout.on('error', () => process.exit(0))
