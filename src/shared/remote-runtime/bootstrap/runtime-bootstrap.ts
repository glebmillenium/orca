import { join } from 'node:path'

export type RuntimeTransportMetadata =
  | {
      kind: 'unix'
      endpoint: string
    }
  | {
      kind: 'named-pipe'
      endpoint: string
    }
  | {
      kind: 'tcp'
      endpoint: string
    }
  | {
      kind: 'websocket'
      endpoint: string
    }

export type RuntimeMetadata = {
  runtimeId: string
  pid: number
  transports: RuntimeTransportMetadata[]
  authToken: string | null
  startedAt: number
}

// Read both legacy singular transport and the newer transports array for older CLI metadata files.
export function findTransport(
  metadata: RuntimeMetadata,
  ...kinds: RuntimeTransportMetadata['kind'][]
): RuntimeTransportMetadata | null {
  const transports = metadata.transports
  if (transports && Array.isArray(transports)) {
    return transports.find((t) => kinds.includes(t.kind)) ?? null
  }
  // Why: backward compatibility with pre-transports-array metadata files.
  const legacy = (metadata as Record<string, unknown>).transport as RuntimeTransportMetadata | null
  if (legacy && kinds.includes(legacy.kind)) {
    return legacy
  }
  return null
}

export function findLocalRuntimeTransport(
  metadata: RuntimeMetadata
): RuntimeTransportMetadata | null {
  return findTransport(metadata, 'unix', 'named-pipe') ?? findTransport(metadata, 'tcp')
}

export function parseLoopbackRuntimeEndpoint(
  endpoint: string,
  allowPortZero = false
): { host: '127.0.0.1'; port: number } {
  const match = /^127\.0\.0\.1:(0|[1-9]\d{0,4})$/.exec(endpoint)
  const port = match ? Number(match[1]) : -1
  if (port < (allowPortZero ? 0 : 1) || port > 65535) {
    throw new Error('Local TCP RPC requires a 127.0.0.1 endpoint with a valid port.')
  }
  return { host: '127.0.0.1', port }
}

export const PRIMARY_RUNTIME_METADATA_FILE = 'orca-runtime.json'

export function getRuntimeMetadataPath(userDataPath: string): string {
  return join(userDataPath, PRIMARY_RUNTIME_METADATA_FILE)
}
