/**
 * Host half of dsh-wayland-control.
 *
 * Owns the on/off gate that the MCP server checks before every tool call.
 * The gate is closed on every DSH start: the agent can only touch the desktop
 * after the user turns it on in Settings -> 桌面控制.
 *
 * State lives in gate.json next to this file, so the stdio MCP server (a
 * separate process) can read it without any IPC or credentials.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/* The switch lives in DSH_HOME, not in the package: npm updates replace the
   package directory, and the state must survive that (it still resets to
   closed on every boot). */
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const GATE_DIR = path.join(DSH_HOME, 'wayland-control')
const GATE_FILE = path.join(GATE_DIR, 'gate.json')
const ROUTE = '/wayland-control/gate'

function readGate() {
  try {
    const raw = JSON.parse(fs.readFileSync(GATE_FILE, 'utf8'))
    return raw && raw.enabled === true
  } catch {
    return false
  }
}

function writeGate(enabled) {
  const value = enabled === true
  const body = JSON.stringify({ enabled: value, updatedAt: new Date().toISOString() }) + '\n'
  const tmp = GATE_FILE + '.' + process.pid + '.tmp'
  try {
    fs.mkdirSync(GATE_DIR, { recursive: true })
    fs.writeFileSync(tmp, body, 'utf8')
    fs.renameSync(tmp, GATE_FILE)
  } catch {
    try { fs.writeFileSync(GATE_FILE, body, 'utf8') } catch { /* gate stays closed */ }
  }
  return value
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  try {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': String(body.length),
    })
    res.end(body)
  } catch { /* response already gone */ }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 8192) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

async function handler(req, res) {
  const method = String((req && req.method) || 'GET').toUpperCase()
  if (method === 'GET' || method === 'HEAD') {
    sendJson(res, 200, { ok: true, enabled: readGate() })
    return
  }
  if (method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'method not allowed' })
    return
  }
  let parsed
  try {
    parsed = JSON.parse(await readBody(req))
  } catch (err) {
    sendJson(res, 400, { ok: false, error: 'invalid json: ' + String((err && err.message) || err) })
    return
  }
  if (!parsed || typeof parsed.enabled !== 'boolean') {
    sendJson(res, 400, { ok: false, error: 'enabled must be a boolean' })
    return
  }
  const enabled = writeGate(parsed.enabled)
  sendJson(res, 200, { ok: true, enabled })
}

export const name = 'dsh-wayland-control'
export const inject = ['webServer']

export function apply(ctx) {
  /* Every DSH run starts closed. */
  writeGate(false)

  const server = (ctx.webServer) || (typeof ctx.get === 'function' ? ctx.get('webServer') : undefined)
  if (!server || typeof server.register !== 'function') {
    try { ctx.logger?.warn?.('[desktop-control] webServer unavailable; gate has no UI endpoint') } catch { /* noop */ }
    return
  }

  ctx.effect(() => {
    const dispose = server.register({ kind: 'exact', path: ROUTE, auth: 'required', handler })
    return () => { try { dispose() } catch { /* noop */ } }
  })
}

export default { name, inject, apply }
