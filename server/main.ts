import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs'
import { extname, join, normalize, resolve } from 'node:path'
import * as auth from './auth.ts'
import * as repo from './git.ts'
import { gitHttp } from './githttp.ts'
import { search, titles } from './search.ts'

const PORT = Number(process.env.PORT ?? 4680)
const DATA = resolve(process.env.WELD_DATA ?? 'data')
const DIST = resolve(import.meta.dirname, '../dist')

mkdirSync(DATA, { recursive: true })
auth.initAuth(DATA)
await repo.init(DATA)

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new HttpError(415, 'JSON attendu')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 10 * 1024 * 1024) throw new HttpError(413, 'Contenu trop volumineux')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpError(400, 'JSON invalide')
  }
}

const str = (v: unknown): string => {
  if (typeof v !== 'string') throw new HttpError(400, 'Paramètre manquant')
  return v
}

async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> {
  const route = `${req.method} ${url.pathname.slice('/api'.length)}`
  const secure = req.headers['x-forwarded-proto'] === 'https'
  const q = (name: string) => str(url.searchParams.get(name))
  const me = auth.userFromCookie(req.headers.cookie)

  switch (route) {
    case 'GET /me':
      return { user: me && auth.publicUser(me), needsSetup: !auth.hasUsers(), repo: repo.REPO_NAME }
    case 'POST /setup': {
      if (auth.hasUsers()) throw new HttpError(403, 'Weld est déjà configuré')
      const user = auth.createUser(await body(req), true)
      res.setHeader('Set-Cookie', auth.sessionCookie(user, secure))
      return { user: auth.publicUser(user) }
    }
    case 'POST /login': {
      const b = await body(req)
      const user = auth.authenticate(str(b.username), str(b.password))
      if (!user) throw new HttpError(401, 'Identifiants incorrects')
      res.setHeader('Set-Cookie', auth.sessionCookie(user, secure))
      return { user: auth.publicUser(user) }
    }
    case 'POST /logout':
      res.setHeader('Set-Cookie', auth.sessionCookie(null, secure))
      return {}
  }

  if (!me) throw new HttpError(401, 'Non connecté')

  switch (route) {
    case 'GET /tree': {
      const [files, names] = await Promise.all([repo.listPages(me.username), titles()])
      return { files: files.map((f) => ({ ...f, title: names.get(f.path) })) }
    }
    case 'GET /page': {
      const rev = url.searchParams.get('rev')
      return rev ? repo.getRevision(q('path'), rev) : repo.getPage(me.username, q('path'))
    }
    case 'GET /raw': {
      const path = q('path')
      const type = ASSET_TYPES[extname(path).toLowerCase()]
      const blob = type ? await repo.readAsset(me.username, path) : null
      if (!blob) throw new HttpError(404, 'Fichier introuvable')
      // « sandbox » empêche un SVG ouvert directement d'exécuter du script sur l'origine de Weld.
      res.writeHead(200, {
        'Content-Type': type,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        'Cache-Control': 'private, max-age=60',
      })
      res.end(blob)
      return
    }
    case 'GET /search':
      return search(q('q'), url.searchParams.get('mode') === 'title' ? 'title' : 'content')
    case 'GET /history':
      return { commits: await repo.history(q('path')) }
    case 'POST /draft': {
      const b = await body(req)
      await repo.saveDraft(me, str(b.path), str(b.content))
      return {}
    }
    case 'POST /discard':
      await repo.discardDraft(me, str((await body(req)).path))
      return {}
    case 'POST /publish': {
      const b = await body(req)
      const base = b.base == null ? null : str(b.base)
      const result = await repo.publish(me, str(b.path), str(b.content), base, String(b.message ?? '').trim())
      if (!result.ok) res.statusCode = 409
      return result
    }
    case 'POST /delete':
      await repo.deletePage(me, str((await body(req)).path))
      return {}
    case 'POST /rename': {
      const b = await body(req)
      await repo.renamePage(me, str(b.from), str(b.to))
      return {}
    }
  }

  if (!me.admin) throw new HttpError(403, 'Réservé aux administrateurs')

  switch (route) {
    case 'GET /users':
      return { users: auth.listUsers() }
    case 'POST /users':
      return { user: auth.publicUser(auth.createUser(await body(req), false)) }
    case 'POST /users/delete': {
      const username = str((await body(req)).username)
      if (username === me.username) throw new HttpError(400, 'Impossible de supprimer votre propre compte')
      auth.deleteUser(username)
      return {}
    }
  }
  throw new HttpError(404, 'Route inconnue')
}

const ASSET_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
}

function serveStatic(res: ServerResponse, url: URL): void {
  let file = join(DIST, normalize(decodeURIComponent(url.pathname)))
  if (!file.startsWith(DIST) || !existsSync(file) || !statSync(file).isFile()) file = join(DIST, 'index.html')
  if (!existsSync(file)) {
    res.writeHead(404).end("Interface non compilée : lancez `npm run build`.\n")
    return
  }
  const immutable = file.includes(`${DIST}/assets/`)
  res.writeHead(200, {
    'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  })
  createReadStream(file).pipe(res)
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  try {
    if (url.pathname.startsWith('/git/')) return gitHttp(req, res, url, DATA)
    if (url.pathname.startsWith('/api/')) {
      const result = await api(req, res, url)
      if (res.writableEnded) return
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(result))
      return
    }
    serveStatic(res, url)
  } catch (e) {
    const status = e instanceof HttpError ? e.status : e instanceof repo.UserError ? 400 : 500
    if (status === 500) console.error(e)
    if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: status === 500 ? 'Erreur interne' : (e as Error).message }))
  }
}).listen(PORT, () => {
  console.log(`Weld écoute sur http://localhost:${PORT}  (données : ${DATA})`)
})
