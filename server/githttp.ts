// Sert le dépôt en HTTP (clone / fetch / push) via le CGI standard `git http-backend`.
import { spawn } from 'node:child_process'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { userFromBasic } from './auth.ts'

export function gitHttp(req: IncomingMessage, res: ServerResponse, url: URL, dataDir: string): void {
  const user = userFromBasic(req.headers.authorization)
  if (!user) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Weld"' }).end('Authentification requise\n')
    return
  }
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    GIT_PROJECT_ROOT: dataDir,
    GIT_HTTP_EXPORT_ALL: '1',
    REQUEST_METHOD: req.method ?? 'GET',
    PATH_INFO: decodeURIComponent(url.pathname.slice('/git'.length)),
    QUERY_STRING: url.search.slice(1),
    CONTENT_TYPE: req.headers['content-type'] ?? '',
    REMOTE_USER: user.username,
    REMOTE_ADDR: req.socket.remoteAddress ?? '',
    GIT_COMMITTER_NAME: user.name,
    GIT_COMMITTER_EMAIL: user.email,
  }
  if (req.headers['content-length']) env.CONTENT_LENGTH = req.headers['content-length']
  if (req.headers['content-encoding']) env.HTTP_CONTENT_ENCODING = String(req.headers['content-encoding'])
  if (req.headers['git-protocol']) env.GIT_PROTOCOL = String(req.headers['git-protocol'])

  const child = spawn('git', ['http-backend'], { env })
  req.pipe(child.stdin)
  child.stdin.on('error', () => {})
  child.stderr.on('data', (d) => process.stderr.write(d))

  // La sortie CGI commence par des en-têtes, séparés du corps par une ligne vide.
  let pending: Buffer | null = Buffer.alloc(0)
  child.stdout.on('data', (chunk: Buffer) => {
    if (!pending) return void res.write(chunk)
    pending = Buffer.concat([pending, chunk])
    let end = pending.indexOf('\r\n\r\n')
    let gap = 4
    if (end < 0) {
      end = pending.indexOf('\n\n')
      gap = 2
    }
    if (end < 0) return
    let status = 200
    for (const line of pending.subarray(0, end).toString('latin1').split(/\r?\n/)) {
      const i = line.indexOf(':')
      const key = line.slice(0, i)
      const value = line.slice(i + 1).trim()
      if (key.toLowerCase() === 'status') status = parseInt(value, 10)
      else res.setHeader(key, value)
    }
    res.writeHead(status)
    res.write(pending.subarray(end + gap))
    pending = null
  })
  child.on('error', () => res.writeHead(500).end())
  child.on('close', () => {
    if (pending && !res.headersSent) res.writeHead(500)
    res.end()
  })
  res.on('close', () => child.kill())
}
