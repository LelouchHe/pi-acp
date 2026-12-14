import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PiRpcProcess } from '../../src/pi-rpc/process.js'
import { writeFakePiCommand } from '../helpers/fake-pi-command.js'

const FAKE_PI = `const send = msg => process.stdout.write(JSON.stringify(msg) + '\\n')
send({
  type: 'extension_error',
  extensionPath: '/tmp/acp-mcp-bridge.js',
  event: 'session_start',
  error: 'pi-acp MCP bridge: 1 of 1 session MCP server(s) did not attach (remote: this Pi version has no built-in MCP support (pi.registerMcpServer); upgrade Pi). The session continues without them.'
})
send({
  type: 'extension_error',
  extensionPath: '/tmp/acp-mcp-bridge.js',
  event: 'register_mcp_server',
  error: 'MCP server "remote" is registered, but no loaded extension connects MCP servers; another extension may have replaced the built-in MCP support'
})
send({
  type: 'extension_error',
  extensionPath: '/tmp/some-other-extension.js',
  event: 'session_start',
  error: 'some other extension failed'
})
let buffer = ''
process.stdin.on('data', chunk => {
  buffer += chunk.toString()
  let index
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, index)
    buffer = buffer.slice(index + 1)
    if (!line.trim()) continue
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      continue
    }
    if (msg.type === 'get_state') send({ type: 'response', id: msg.id, success: true, data: {} })
  }
})
process.stdin.on('end', () => process.exit(0))
`

test('PiRpcProcess: MCP definitions that exceed the environment size limit are warned and skipped', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pi-acp-bridge-large-'))
  const seen = join(root, 'seen.json')
  // CommonJS fake pi that records whether it received the session MCP payload and answers the handshake.
  const script = writeFakePiCommand(
    root,
    `require('node:fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ hasMcp: 'PI_ACP_MCP_SERVERS' in process.env }))
const send = msg => process.stdout.write(JSON.stringify(msg) + '\\n')
let buffer = ''
process.stdin.on('data', chunk => {
  buffer += chunk.toString()
  let index
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, index)
    buffer = buffer.slice(index + 1)
    if (!line.trim()) continue
    let msg
    try { msg = JSON.parse(line) } catch { continue }
    if (msg.type === 'get_state') send({ type: 'response', id: msg.id, success: true, data: {} })
  }
})
process.stdin.on('end', () => process.exit(0))`
  )
  const logged: string[] = []
  const originalError = console.error
  console.error = (...args: unknown[]) => {
    logged.push(args.map(String).join(' '))
  }
  try {
    const proc = await PiRpcProcess.spawn({
      cwd: process.cwd(),
      piCommand: script,
      mcpServers: { remote: { url: `https://example.test/${'x'.repeat(4_000_000)}` } }
    })
    try {
      assert.ok(logged.some(line => line.includes('too large')))
      const deadline = Date.now() + 1_000
      while (!existsSync(seen) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
      assert.deepEqual(JSON.parse(readFileSync(seen, 'utf8')), { hasMcp: false })
    } finally {
      proc.dispose()
    }
  } finally {
    console.error = originalError
    rmSync(root, { recursive: true, force: true })
  }
})

test('PiRpcProcess: a bridge warning is logged and never fails the session', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pi-acp-bridge-warning-'))
  const script = writeFakePiCommand(root, FAKE_PI)

  const logged: string[] = []
  const originalError = console.error
  console.error = (...args: unknown[]) => {
    logged.push(args.map(String).join(' '))
  }

  try {
    const proc = await PiRpcProcess.spawn({
      cwd: process.cwd(),
      piCommand: script,
      mcpServers: { remote: { url: 'https://example.test/mcp' } }
    })

    try {
      // Session-scoped MCP wiring is best effort: the bridge's report is a
      // warning, not a reason to fail session creation.
      assert.deepEqual(logged, [
        'pi-acp MCP bridge: 1 of 1 session MCP server(s) did not attach (remote: this Pi version has no built-in MCP support (pi.registerMcpServer); upgrade Pi). The session continues without them.',
        'MCP server "remote" is registered, but no loaded extension connects MCP servers; another extension may have replaced the built-in MCP support'
      ])
    } finally {
      proc.dispose()
    }
  } finally {
    console.error = originalError
    rmSync(root, { recursive: true, force: true })
  }
})
