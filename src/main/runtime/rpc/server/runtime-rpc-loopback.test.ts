import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrcaRuntimeRpcServer } from './runtime-rpc'
import { readRuntimeMetadata } from './runtime-metadata'
import { sendRequest } from '../../../../cli/runtime/connection/transport'

it('publishes the bound loopback TCP endpoint and enforces runtime authentication', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-loopback-'))
  const runtime = new OrcaRuntimeService()
  const server = new OrcaRuntimeRpcServer({ runtime, methods: [], userDataPath })
  try {
    await server.start()
    const metadata = readRuntimeMetadata(userDataPath)!
    expect(metadata.transports[0]?.kind).toBe(process.platform === 'win32' ? 'named-pipe' : 'unix')
    const tcp = metadata.transports.find((transport) => transport.kind === 'tcp')!
    expect(tcp).toMatchObject({
      kind: 'tcp',
      endpoint: expect.stringMatching(/^127\.0\.0\.1:[1-9]\d*$/)
    })
    const response = await sendRequest(
      { ...metadata, transports: [tcp], authToken: 'wrong-token' },
      'status.get',
      {},
      2000
    )
    expect(response).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
    const authenticated = await sendRequest(
      { ...metadata, transports: [tcp] },
      'status.get',
      {},
      2000
    )
    expect(authenticated).toMatchObject({ ok: false, error: { code: 'method_not_found' } })
  } finally {
    await server.stop()
    rmSync(userDataPath, { recursive: true, force: true })
  }
})
