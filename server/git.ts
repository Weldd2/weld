// Toutes les opérations Git se font sur un repo bare, sans arbre de travail,
// via la plomberie git (index temporaire, commit-tree, update-ref).
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const REPO_NAME = 'docs.git'
const MAIN = 'main'
const ZERO = '0'.repeat(40)

export interface Author {
  username: string
  name: string
  email: string
}

export interface Change {
  path: string
  content: string | null // null = suppression
}

export class GitError extends Error {
  code: number
  stdout: string
  constructor(message: string, code: number, stdout: string) {
    super(message)
    this.code = code
    this.stdout = stdout
  }
}

export class UserError extends Error {}

let repoDir = ''

function git(args: string[], opts: { input?: string; env?: Record<string, string> } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      { cwd: repoDir, env: { ...process.env, ...opts.env }, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) reject(new GitError(stderr || err.message, typeof err.code === 'number' ? err.code : -1, stdout))
        else resolve(stdout)
      },
    )
    if (opts.input !== undefined) child.stdin!.end(opts.input)
  })
}

async function tryGit(args: string[]): Promise<string | null> {
  try {
    return await git(args)
  } catch (e) {
    if (e instanceof GitError) return null
    throw e
  }
}

// Sérialise les écritures faites par l'interface. Les pushs git externes restent
// protégés par le compare-and-swap de update-ref.
let queue: Promise<unknown> = Promise.resolve()
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn)
  queue = run.catch(() => {})
  return run
}

export function validPath(path: unknown): path is string {
  if (typeof path !== 'string' || path.length > 400 || !path.endsWith('.md')) return false
  return path.split('/').every((s) => s !== '' && !s.startsWith('.') && !/[\x00-\x1f\\:]/.test(s))
}

function checkPath(path: unknown): asserts path is string {
  if (!validPath(path)) throw new UserError('Chemin invalide (attendu : dossier/page.md)')
}

const draftRef = (username: string) => `refs/heads/draft/${username}`
const mainRef = `refs/heads/${MAIN}`

async function resolve(ref: string): Promise<string | null> {
  const out = await tryGit(['rev-parse', '--verify', '-q', `${ref}^{commit}`])
  return out ? out.trim() : null
}

async function read(rev: string, path: string): Promise<string | null> {
  return tryGit(['cat-file', 'blob', `${rev}:${path}`])
}

async function treeOf(rev: string): Promise<string> {
  return (await git(['rev-parse', `${rev}^{tree}`])).trim()
}

async function changed(from: string, to: string): Promise<Map<string, string>> {
  const out = await git(['diff', '--name-status', '--no-renames', '-z', from, to])
  const parts = out.split('\0')
  const map = new Map<string, string>()
  for (let i = 0; i + 1 < parts.length; i += 2) map.set(parts[i + 1], parts[i])
  return map
}

function identity(a: Author): Record<string, string> {
  return {
    GIT_AUTHOR_NAME: a.name,
    GIT_AUTHOR_EMAIL: a.email,
    GIT_COMMITTER_NAME: a.name,
    GIT_COMMITTER_EMAIL: a.email,
  }
}

async function commitTree(tree: string, parents: string[], message: string, author: Author): Promise<string> {
  const args = ['commit-tree', tree, '-m', message]
  for (const p of parents) args.push('-p', p)
  return (await git(args, { env: identity(author) })).trim()
}

/** Crée un commit appliquant `changes` sur `parent`, puis déplace `ref` (CAS sur `expected`). */
async function commit(
  ref: string,
  expected: string | null,
  parent: string,
  changes: Change[],
  message: string,
  author: Author,
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'weld-'))
  try {
    const env = { GIT_INDEX_FILE: join(dir, 'index') }
    await git(['read-tree', parent], { env })
    for (const c of changes) {
      if (c.content === null) {
        // Mode 0 = retrait de l'index (--force-remove exige un arbre de travail).
        await git(['update-index', '-z', '--index-info'], { env, input: `0 ${ZERO}\t${c.path}\0` })
      } else {
        const blob = (await git(['hash-object', '-w', '--stdin'], { input: c.content })).trim()
        await git(['update-index', '--add', '--cacheinfo', '100644', blob, c.path], { env })
      }
    }
    const tree = (await git(['write-tree'], { env })).trim()
    const sha = await commitTree(tree, [parent], message, author)
    await git(['update-ref', ref, sha, expected ?? ZERO])
    return sha
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Fusion à trois voies d'un fichier. Renvoie null en cas de conflit. */
async function mergeFile(base: string, mine: string, theirs: string): Promise<string | null> {
  const dir = await mkdtemp(join(tmpdir(), 'weld-'))
  try {
    await Promise.all([
      writeFile(join(dir, 'mine'), mine),
      writeFile(join(dir, 'base'), base),
      writeFile(join(dir, 'theirs'), theirs),
    ])
    return await git(['merge-file', '-p', join(dir, 'mine'), join(dir, 'base'), join(dir, 'theirs')])
  } catch (e) {
    if (e instanceof GitError && e.code > 0 && e.code < 128) return null
    throw e
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------- brouillons

interface DraftState {
  main: string
  draft: string | null
  base: string // merge-base(draft, main), ou main s'il n'y a pas de brouillon
  files: Map<string, string> // pages modifiées dans le brouillon -> statut (A/M/D)
}

async function draftState(username: string): Promise<DraftState> {
  const main = (await resolve(mainRef))!
  const draft = await resolve(draftRef(username))
  if (!draft) return { main, draft, base: main, files: new Map() }
  const base = (await git(['merge-base', draft, main])).trim()
  const own = await changed(base, draft)
  const vsMain = await changed(main, draft)
  const files = new Map<string, string>()
  for (const [path] of own) {
    const status = vsMain.get(path)
    if (status && validPath(path)) files.set(path, status)
  }
  return { main, draft, base, files }
}

/** Intègre main dans le brouillon si la fusion est propre ; supprime la branche si elle n'apporte plus rien. */
async function syncDraft(author: Author, prune: boolean): Promise<void> {
  const ref = draftRef(author.username)
  let draft = await resolve(ref)
  if (!draft) return
  const main = (await resolve(mainRef))!
  const base = (await git(['merge-base', draft, main])).trim()
  if (base !== main && base !== draft) {
    try {
      const tree = (await git(['merge-tree', '--write-tree', draft, main])).split('\n')[0].trim()
      const sha = await commitTree(tree, [draft, main], `Fusion de ${MAIN} dans le brouillon`, author)
      await git(['update-ref', ref, sha, draft])
      draft = sha
    } catch (e) {
      // Conflit : on laisse le brouillon tel quel, il sera résolu à la publication de la page.
      if (!(e instanceof GitError && e.code === 1)) throw e
    }
  }
  if (prune && (base === draft || (await treeOf(draft)) === (await treeOf(main)))) {
    await git(['update-ref', '-d', ref, draft])
  }
}

// ---------------------------------------------------------------- API

export async function init(dataDir: string): Promise<void> {
  repoDir = join(dataDir, REPO_NAME)
  if (!existsSync(repoDir)) {
    await mkdir(repoDir, { recursive: true })
    await git(['init', '--bare', '-b', MAIN])
  }
  await git(['config', 'http.receivepack', 'true'])
  if (!(await resolve(mainRef))) {
    const welcome = '# Bienvenue sur Weld\n\nCette page vit dans un dépôt Git. Modifiez-la ici, ou clonez le dépôt.\n'
    const blob = (await git(['hash-object', '-w', '--stdin'], { input: welcome })).trim()
    const tree = (await git(['mktree'], { input: `100644 blob ${blob}\tindex.md\n` })).trim()
    const author = { username: 'weld', name: 'Weld', email: 'weld@localhost' }
    const sha = await commitTree(tree, [], 'Initialisation', author)
    await git(['update-ref', mainRef, sha, ZERO])
  }
}

export async function listPages(username: string): Promise<{ path: string; draft?: string }[]> {
  const state = await draftState(username)
  const out = await git(['ls-tree', '-r', '--name-only', '-z', state.main])
  const paths = new Set(out.split('\0').filter(validPath))
  for (const [path, status] of state.files) if (status !== 'D') paths.add(path)
  return [...paths].sort().map((path) => ({ path, draft: state.files.get(path) }))
}

export async function getPage(username: string, path: string) {
  checkPath(path)
  const state = await draftState(username)
  const published = (await read(state.main, path)) !== null
  const status = state.files.get(path)
  if (status && status !== 'D') {
    return { content: (await read(state.draft!, path))!, base: state.base, draft: true, published }
  }
  const content = await read(state.main, path)
  if (content === null) throw new UserError('Page introuvable')
  return { content, base: state.main, draft: false, published }
}

/** Fichier binaire du dépôt (image d'une page) : version publiée, sinon celle du brouillon. */
export async function readAsset(username: string, path: string): Promise<Buffer | null> {
  if (!path.split('/').every((p) => p !== '' && !p.startsWith('.') && !/[\x00-\x1f\\:]/.test(p))) return null
  const refs = [mainRef, draftRef(username)]
  for (const ref of refs) {
    const blob = await new Promise<Buffer | null>((done) =>
      execFile(
        'git',
        ['cat-file', 'blob', `${ref}:${path}`],
        { cwd: repoDir, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 },
        (err, stdout) => done(err ? null : stdout),
      ),
    )
    if (blob) return blob
  }
  return null
}

/** Toutes les pages publiées, lues en un seul appel git (sert à l'index de recherche). */
export async function allPages(): Promise<{ sha: string; pages: { path: string; content: string }[] }> {
  const sha = (await resolve(mainRef))!
  const entries = (await git(['ls-tree', '-r', '-z', sha]))
    .split('\0')
    .filter(Boolean)
    .map((line) => ({ blob: line.split(/[ \t]/)[2], path: line.slice(line.indexOf('\t') + 1) }))
    .filter((e) => validPath(e.path))
  const out = await new Promise<Buffer>((done, fail) => {
    const child = execFile(
      'git',
      ['cat-file', '--batch'],
      { cwd: repoDir, encoding: 'buffer', maxBuffer: 512 * 1024 * 1024 },
      (err, stdout) => (err ? fail(err) : done(stdout)),
    )
    child.stdin!.end(entries.map((e) => e.blob).join('\n') + '\n')
  })
  // Sortie : « <sha> blob <taille>\n<contenu>\n » pour chaque objet, dans l'ordre demandé.
  const pages = []
  let offset = 0
  for (const entry of entries) {
    const eol = out.indexOf(10, offset)
    const size = Number(out.subarray(offset, eol).toString().split(' ')[2])
    pages.push({ path: entry.path, content: out.subarray(eol + 1, eol + 1 + size).toString('utf8') })
    offset = eol + 1 + size + 1
  }
  return { sha, pages }
}

export const mainSha = () => resolve(mainRef)

export async function getRevision(path: string, rev: string) {
  checkPath(path)
  if (!/^[0-9a-f]{40}$/.test(rev)) throw new UserError('Révision invalide')
  const content = await read(rev, path)
  if (content === null) throw new UserError('Page introuvable dans cette révision')
  return { content }
}

export function saveDraft(author: Author, path: string, content: string): Promise<void> {
  checkPath(path)
  return locked(async () => {
    await syncDraft(author, false)
    const ref = draftRef(author.username)
    const draft = await resolve(ref)
    const parent = draft ?? (await resolve(mainRef))!
    if ((await read(parent, path)) !== content) {
      await commit(ref, draft, parent, [{ path, content }], `Brouillon : ${path}`, author)
    }
    await syncDraft(author, true)
  })
}

export function discardDraft(author: Author, path: string): Promise<void> {
  checkPath(path)
  return locked(async () => {
    const ref = draftRef(author.username)
    const draft = await resolve(ref)
    if (!draft) return
    const content = await read((await resolve(mainRef))!, path)
    if ((await read(draft, path)) !== content) {
      await commit(ref, draft, draft, [{ path, content }], `Abandon du brouillon : ${path}`, author)
    }
    await syncDraft(author, true)
  })
}

export type PublishResult = { ok: true } | { ok: false; theirs: string | null; head: string }

export function publish(
  author: Author,
  path: string,
  content: string,
  base: string | null,
  message: string,
): Promise<PublishResult> {
  checkPath(path)
  if (base !== null && !/^[0-9a-f]{40}$/.test(base)) throw new UserError('Base invalide')
  return locked(async () => {
    let result = content
    for (let attempt = 0; ; attempt++) {
      const head = (await resolve(mainRef))!
      const theirs = await read(head, path)
      const original = base ? await read(base, path) : null
      if (theirs === content) break
      if (theirs === original) {
        result = content
      } else {
        // La page a changé sur main depuis le chargement : fusion à trois voies.
        const merged = theirs !== null && original !== null ? await mergeFile(original, content, theirs) : null
        if (merged === null) return { ok: false, theirs, head }
        result = merged
      }
      try {
        await commit(mainRef, head, head, [{ path, content: result }], message || `Mise à jour de ${path}`, author)
        break
      } catch (e) {
        // main a bougé entre-temps (push git) : on recommence.
        if (attempt >= 3 || !(e instanceof GitError)) throw e
      }
    }
    // Le brouillon de cette page est maintenant publié.
    const ref = draftRef(author.username)
    const draft = await resolve(ref)
    if (draft && (await read(draft, path)) !== result) {
      await commit(ref, draft, draft, [{ path, content: result }], `Publication de ${path}`, author)
    }
    await syncDraft(author, true)
    return { ok: true }
  })
}

export function deletePage(author: Author, path: string): Promise<void> {
  checkPath(path)
  return locked(async () => {
    const head = (await resolve(mainRef))!
    if ((await read(head, path)) !== null) {
      await commit(mainRef, head, head, [{ path, content: null }], `Suppression de ${path}`, author)
    }
    const ref = draftRef(author.username)
    const draft = await resolve(ref)
    if (draft && (await read(draft, path)) !== null) {
      await commit(ref, draft, draft, [{ path, content: null }], `Suppression de ${path}`, author)
    }
    await syncDraft(author, true)
  })
}

export function renamePage(author: Author, from: string, to: string): Promise<void> {
  checkPath(from)
  checkPath(to)
  return locked(async () => {
    const state = await draftState(author.username)
    if (state.files.has(from)) throw new UserError("Publiez ou abandonnez le brouillon de cette page avant de la renommer")
    const content = await read(state.main, from)
    if (content === null) throw new UserError('Page introuvable')
    if ((await read(state.main, to)) !== null || state.files.has(to)) throw new UserError('Une page existe déjà à cet emplacement')
    await commit(
      mainRef,
      state.main,
      state.main,
      [
        { path: from, content: null },
        { path: to, content },
      ],
      `Renommage de ${from} en ${to}`,
      author,
    )
    await syncDraft(author, true)
  })
}

export async function history(path: string) {
  checkPath(path)
  const out = await git(['log', '-n', '100', '--format=%H%x1f%an%x1f%aI%x1f%s%x1e', MAIN, '--', path])
  return out
    .split('\x1e')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [sha, author, date, subject] = l.split('\x1f')
      return { sha, author, date, subject }
    })
}
