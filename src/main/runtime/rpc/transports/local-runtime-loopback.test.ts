import '../../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import * as Net from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  findLocalRuntimeTransport,
  findTransport,
  type RuntimeMetadata
} from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { UnixSocketTransport } from './unix-socket-transport'
import { sendRequest } from '../../../../cli/runtime/connection/transport'

vi.mock('node:net', async (importOriginal) => {
  const actual = await importOriginal<typeof Net>()
  return { ...actual, createConnection: vi.fn(actual.createConnection) }
})

const listeners: UnixSocketTransport[] = []
const metadata: RuntimeMetadata = {
  runtimeId: 'loopback-runtime',
  pid: process.pid,
  authToken: 'loopback-token',
  startedAt: 1,
  transports: [{ kind: 'named-pipe', endpoint: '\\\\.\\pipe\\orca-test-denied' }]
}

afterEach(async () => {
  await Promise.all(listeners.splice(0).map((listener) => listener.stop()))
  vi.mocked(Net.createConnection).mockReset()
  const actual = await vi.importActual<typeof Net>('node:net')
  vi.mocked(Net.createConnection).mockImplementation(actual.createConnection)
})

function denyPipe(code: string): void {
  vi.mocked(Net.createConnection).mockImplementationOnce(() => {
    const socket = new Net.Socket()
    process.nextTick(() => socket.destroy(Object.assign(new Error('pipe blocked'), { code })))
    return socket
  })
}

async function listen(): Promise<RuntimeMetadata> {
  const listener = new UnixSocketTransport({ kind: 'tcp', endpoint: '127.0.0.1:0' })
  listeners.push(listener)
  listener.onMessage((line, reply) => {
    const request: Record<string, unknown> = JSON.parse(line)
    reply(
      JSON.stringify({
        id: request.id,
        ok: true,
        result: request,
        _meta: { runtimeId: 'loopback-runtime' }
      })
    )
  })
  await listener.start()
  // TCP appears first to ensure the CLI still attempts the pipe first.
  return { ...metadata, transports: [listener.metadata, ...metadata.transports] }
}

describe('local TCP RPC fallback', () => {
  it.each(['EPERM', 'EACCES'])('sends authenticated NDJSON after pipe %s', async (code) => {
    const advertised = await listen()
    denyPipe(code)
    const response = await sendRequest(
      advertised,
      'terminal.write',
      { terminalId: 'term-test', data: 'hello' },
      2000
    )
    expect(response).toMatchObject({
      ok: true,
      result: {
        authToken: 'loopback-token',
        method: 'terminal.write',
        params: { terminalId: 'term-test', data: 'hello' }
      }
    })
  })

  it('preserves access denial when the TCP listener is unavailable', async () => {
    const advertised = await listen()
    await listeners[0]!.stop()
    denyPipe('EPERM')
    await expect(sendRequest(advertised, 'terminal.write', {}, 2000)).rejects.toMatchObject({
      code: 'runtime_access_denied'
    })
  })

  it('keeps legacy pipe denial and never selects a pairing websocket', async () => {
    const advertised: RuntimeMetadata = {
      ...metadata,
      transports: [{ kind: 'websocket', endpoint: 'ws://127.0.0.1:12345' }]
    }
    expect(findTransport(advertised, 'unix', 'named-pipe', 'tcp')).toBeNull()
    expect(findLocalRuntimeTransport(advertised)).toBeNull()
    await expect(sendRequest(advertised, 'terminal.write', {}, 2000)).rejects.toMatchObject({
      code: 'runtime_unavailable'
    })
    denyPipe('EPERM')
    await expect(sendRequest(metadata, 'terminal.write', {}, 2000)).rejects.toMatchObject({
      code: 'runtime_access_denied'
    })
  })

  it('does not retry a refused pipe on TCP', async () => {
    const advertised = await listen()
    denyPipe('ECONNREFUSED')
    await expect(sendRequest(advertised, 'terminal.write', {}, 2000)).rejects.toMatchObject({
      code: 'runtime_unavailable'
    })
  })

  it('never replays a request after the primary connection has opened', async () => {
    const advertised = await listen()
    const actual = await vi.importActual<typeof Net>('node:net')
    let primarySocket: Net.Socket
    const received: unknown[] = []
    listeners[0]!.onMessage((line) => {
      received.push(JSON.parse(line))
      primarySocket.destroy(Object.assign(new Error('connection lost'), { code: 'EPERM' }))
    })
    vi.mocked(Net.createConnection).mockImplementationOnce(() => {
      primarySocket = actual.createConnection({
        host: '127.0.0.1',
        port: Number(advertised.transports[0]!.endpoint.split(':')[1])
      })
      return primarySocket
    })
    await expect(sendRequest(advertised, 'terminal.write', {}, 2000)).rejects.toMatchObject({
      code: 'runtime_access_denied'
    })
    expect(received).toHaveLength(1)
  })

  it.each(['0.0.0.0:12345', '192.168.1.1:12345', 'localhost:12345', '127.0.0.1:0'])(
    'rejects unsafe TCP destination %s before sending the token',
    async (endpoint) => {
      await expect(
        sendRequest(
          { ...metadata, transports: [{ kind: 'tcp', endpoint }] },
          'status.get',
          {},
          2000
        )
      ).rejects.toThrow('127.0.0.1 endpoint')
    }
  )

  it.each(['0.0.0.0:0', '192.168.1.1:0', 'localhost:0'])('refuses bind at %s', async (endpoint) => {
    const listener = new UnixSocketTransport({ kind: 'tcp', endpoint })
    await expect(listener.start()).rejects.toThrow('127.0.0.1 endpoint')
  })
})
