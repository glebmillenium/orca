import { createConnection, type Socket } from 'node:net'
import {
  findLocalRuntimeTransport,
  findTransport,
  parseLoopbackRuntimeEndpoint,
  type RuntimeMetadata,
  type RuntimeTransportMetadata
} from '../bootstrap/runtime-bootstrap'

type LocalRuntimeHandlers = {
  onConnect: () => void
  onData: (chunk: string) => void
  onError: (error: Error) => void
  onClose: () => void
}

export type LocalRuntimeConnection = {
  readonly destroyed: boolean
  readonly writable: boolean
  write: (data: string) => boolean
  end: () => void
  destroy: () => void
}

export function connectLocalRuntime(
  metadata: RuntimeMetadata,
  handlers: LocalRuntimeHandlers
): LocalRuntimeConnection {
  const primary = findLocalRuntimeTransport(metadata)
  if (!primary || typeof primary.endpoint !== 'string' || !primary.endpoint.trim()) {
    throw new Error('No compatible local RPC transport in Orca runtime metadata.')
  }
  const fallback = primary.kind === 'tcp' ? null : findTransport(metadata, 'tcp')
  let socket: Socket
  let connected = false
  let closed = false
  let deniedError: Error | null = null

  const open = (transport: RuntimeTransportMetadata): void => {
    const next =
      transport.kind === 'tcp'
        ? createConnection(parseLoopbackRuntimeEndpoint(transport.endpoint))
        : createConnection(transport.endpoint)
    socket = next
    next.setEncoding('utf8')
    next.once('connect', () => {
      if (closed || socket !== next) {
        return
      }
      connected = true
      handlers.onConnect()
    })
    next.on('data', (chunk: string) => {
      if (!closed && socket === next) {
        handlers.onData(chunk)
      }
    })
    // Keep the listener for late errors from a destroyed, superseded pipe.
    next.on('error', (error: NodeJS.ErrnoException) => {
      if (closed || socket !== next) {
        return
      }
      if (
        !connected &&
        transport.kind !== 'tcp' &&
        fallback &&
        (error.code === 'EPERM' || error.code === 'EACCES')
      ) {
        deniedError = error
        try {
          open(fallback)
          next.destroy()
          return
        } catch {
          // Invalid fallback metadata must never redirect the capability token.
        }
      }
      handlers.onError(connected ? error : (deniedError ?? error))
    })
    next.once('close', () => {
      if (!closed && socket === next) {
        handlers.onClose()
      }
    })
  }

  open(primary)
  return {
    get destroyed() {
      return socket.destroyed
    },
    get writable() {
      return !closed && socket.writable
    },
    write: (data) => socket.write(data),
    end: () => {
      closed = true
      socket.end()
    },
    destroy: () => {
      closed = true
      socket.destroy()
    }
  }
}
