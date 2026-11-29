#!/usr/bin/env node
/**
 * Smoke test: MCP handshake, tool list, and the gate.
 * The live check (gate open -> screen_info) runs only when a Wayland session
 * is available, so CI without a display can still verify the protocol.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'dwc-test-'))
const gate = join(dir, 'gate.json')
const child = spawn(process.execPath, [join(import.meta.dirname, '..', 'server.mjs')], {
  env: { ...process.env, WAYLAND_CONTROL_GATE: gate },
  stdio: ['pipe', 'pipe', 'inherit'],
})

let buffer = ''
let id = 0
const pending = new Map()
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buffer += chunk
  let i
  while ((i = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, i)
    buffer = buffer.slice(i + 1)
    if (!line.trim()) continue
    const msg = JSON.parse(line)
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg)
      pending.delete(msg.id)
    }
  }
})

function request(method, params) {
  const n = ++id
  return new Promise((resolve) => {
    pending.set(n, resolve)
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n')
  })
}

function assert(ok, message) {
  if (!ok) {
    console.error('FAIL: ' + message)
    process.exit(1)
  }
}

const init = await request('initialize', {
  protocolVersion: '2024-11-05',
  capabilities: {},
  clientInfo: { name: 'smoke', version: '0' },
})
assert(init.result && init.result.serverInfo.name === 'desktop-control', 'initialize handshake')

const list = await request('tools/list', {})
assert(list.result.tools.length >= 14, 'expected 14 tools')

writeFileSync(gate, JSON.stringify({ enabled: false }))
const blocked = await request('tools/call', { name: 'screen_info', arguments: {} })
assert(blocked.result && blocked.result.isError === true, 'gate closed blocks tools')

if (process.env.WAYLAND_DISPLAY) {
  writeFileSync(gate, JSON.stringify({ enabled: true }))
  const open = await request('tools/call', { name: 'screen_info', arguments: {} })
  assert(open.result && !open.result.isError, 'gate open allows tools')
  console.log('live Wayland check: ok')
} else {
  console.log('live Wayland check: skipped (no WAYLAND_DISPLAY)')
}

child.stdin.end()
rmSync(dir, { recursive: true, force: true })
console.log('smoke: ok')
