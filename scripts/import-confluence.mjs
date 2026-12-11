#!/usr/bin/env node
// Convertit un espace Confluence en pages Markdown, à partir d'un export HTML
// (Espace > Exporter > HTML) ou directement par l'API REST :
//
//   npm run import:confluence -- <export.zip | dossier> <dossier de sortie> [--force]
//   CONFLUENCE_TOKEN=... npm run import:confluence -- --api <url> --space <CLÉ> <dossier de sortie> [--force]
//
// Le dossier de sortie est typiquement un clone du dépôt Weld (ou un de ses sous-dossiers) :
// il reste ensuite à relire, commiter et pousser.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, posix, resolve } from 'node:path'
import domino from '@mixmark-io/domino'
import TurndownService from 'turndown'
import { gfm } from '@joplin/turndown-plugin-gfm'

const USAGE = `Usage :
  npm run import:confluence -- <export.zip | dossier> <dossier de sortie> [--force]
  CONFLUENCE_TOKEN=... npm run import:confluence -- --api <url de Confluence> --space <CLÉ> <dossier de sortie> [--force] [--max-size <Mo>]`

const args = process.argv.slice(2)
const flags = {}
const positional = []
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--force' || args[i] === '--refetch') flags[args[i].slice(2)] = true
  else if (['--api', '--space', '--max-size'].includes(args[i])) flags[args[i].slice(2)] = args[++i]
  else positional.push(args[i])
}
const force = !!flags.force
// Au-delà de cette taille (vidéos, archives…), la pièce jointe n'est pas copiée : le lien pointe vers Confluence.
const maxBytes = Number(flags['max-size'] ?? 20) * 1024 * 1024
/** Chemin local d'une pièce jointe -> URL d'origine, pour celles qui n'ont pas été téléchargées. */
const remote = new Map()
const ASSETS = 'assets/confluence'
/** Pièces jointes déjà présentes dans le dossier de sortie (import précédent) : ni retéléchargées ni recopiées. */
const kept = new Set()
const output = positional.pop()
const input = positional.pop()
if (!output || (flags.api ? !flags.space : !input)) {
  console.error(USAGE)
  process.exit(1)
}

const all = (node, selector) => Array.from(node.querySelectorAll(selector))
const kids = (node) => Array.from(node.children)
const inside = (node, tag) => {
  for (let p = node.parentNode; p; p = p.parentNode) if (p.nodeName === tag) return true
  return false
}
const text = (node) => (node?.textContent ?? '').replace(/\s+/g, ' ').trim()
const decode = (href) => {
  try {
    return decodeURIComponent(href)
  } catch {
    return href
  }
}

const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
// Les parenthèses sont encodées aussi : dans une destination de lien Markdown, elles la tronqueraient.
const encodeSegment = (s) => encodeURIComponent(s).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'))
const encodePath = (p) => p.split('/').map(encodeSegment).join('/')

// ---------------------------------------------------------------- lecture par l'API REST

/**
 * Télécharge un espace par l'API (un droit de lecture suffit) et le range sur disque
 * sous la même forme qu'un export HTML, pour que la suite du script soit commune.
 */
async function fetchSpace(baseUrl, space, dir) {
  const base = baseUrl.replace(/\/+$/, '')
  const origin = new URL(base).origin
  const token = process.env.CONFLUENCE_TOKEN
  if (!token) {
    console.error("Définissez CONFLUENCE_TOKEN (jeton d'accès personnel Confluence).")
    process.exit(1)
  }
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' }

  async function get(url) {
    const res = await fetch(url, { headers })
    if (res.status === 401 || res.status === 403) throw new Error(`accès refusé (${res.status}) : jeton invalide ou droits insuffisants`)
    if (!res.ok) throw new Error(`${res.status} ${res.statusText} sur ${url}`)
    return res
  }

  // 1. Toutes les pages de l'espace, avec leur HTML rendu et leurs parents.
  const pages = []
  for (let start = 0; ; ) {
    const query = new URLSearchParams({ spaceKey: space, type: 'page', status: 'current', expand: 'body.export_view,body.storage,ancestors', limit: '50', start: String(start) })
    const res = await get(`${base}/rest/api/content?${query}`)
    if (!res.headers.get('content-type')?.includes('json')) {
      throw new Error("la réponse n'est pas du JSON (redirection vers une page de connexion ?) : vérifiez l'URL et le jeton")
    }
    const data = await res.json()
    pages.push(...data.results)
    process.stderr.write(`\r${pages.length} pages lues…`)
    if (!data.results.length || !data._links?.next) break
    start += data.results.length
  }
  process.stderr.write('\n')
  if (!pages.length) throw new Error(`aucune page lisible dans l'espace « ${space} »`)

  const byId = new Map(pages.map((p) => [p.id, p]))
  const byTitle = new Map(pages.map((p) => [p.title, p]))

  // 2. Liens et images : pages de l'espace -> <id>.html, pièces jointes -> attachments/<id>/<nom> (téléchargées).
  const downloads = new Map() // URL -> chemin local
  let failed = 0
  let tooBig = 0
  let unknownMacros = 0

  function localize(url) {
    if (!url || /^(#|mailto:|data:)/i.test(url)) return url
    let u
    try {
      u = new URL(url, `${base}/`)
    } catch {
      return url
    }
    if (u.origin !== origin) return url
    const path = decode(u.pathname)
    // Deux formes : /download/attachments/<id>/<fichier> et /download/attachments/embedded-page/<espace>/<titre>/<fichier>
    const file = /\/download\/(?:attachments|thumbnails)\/(.+)\/([^/]+)$/.exec(u.pathname)
    if (file) {
      const owner = file[1].split('/').map(decode)
      const title = owner.at(-1)
      const folder = /^\d+$/.test(file[1]) ? file[1] : (byTitle.get(title) ?? byTitle.get(title.replace(/\+/g, ' ')))?.id ?? slug(owner.join('-'))
      const local = `attachments/${folder}/${decode(file[2]).replace(/[\\/]/g, '_')}`
      downloads.set(`${origin}${u.pathname.replace('/download/thumbnails/', '/download/attachments/')}`, local)
      return encodePath(local)
    }
    const id = u.searchParams.get('pageId') ?? /\/pages\/(\d+)(?:\/|$)/.exec(path)?.[1]
    const display = /\/display\/([^/]+)\/([^/]+)$/.exec(u.pathname)
    const target = id ? byId.get(id) : display && decode(display[1]) === space ? byTitle.get(decode(display[2].replace(/\+/g, ' '))) : null
    return target ? `${target.id}.html` : u.href
  }

  for (const page of pages) {
    const doc = domino.createDocument(`<div id="main-content">${page.body?.export_view?.value ?? ''}</div>`)
    // Macros que Confluence ne sait pas rendre hors de son interface (mermaid…) : on reprend leur source si elle existe.
    const storage = page.body?.storage?.value ?? ''
    const seen = {}
    for (const img of all(doc, 'img[src*="placeholder/unknown-macro"]')) {
      const name = /[?&]name=([^&]+)/.exec(img.getAttribute('src'))?.[1] ?? ''
      const macros = storage.match(new RegExp(`<ac:structured-macro[^>]*ac:name="${name}"[\\s\\S]*?</ac:structured-macro>`, 'g')) ?? []
      const code = /<!\[CDATA\[([\s\S]*?)\]\]>/.exec(macros[(seen[name] = (seen[name] ?? -1) + 1)] ?? '')?.[1]
      let node
      if (code) {
        node = doc.createElement('pre')
        node.setAttribute('data-syntaxhighlighter-params', `brush: ${name.replace(/-cloud$/, '')}`)
        node.textContent = code
      } else {
        node = doc.createElement('a')
        node.setAttribute('href', `${base}/pages/viewpage.action?pageId=${page.id}`)
        node.setAttribute('data-original', '')
        node.textContent = `[macro « ${name} » non importée : voir la page d'origine]`
        unknownMacros++
      }
      img.parentNode.replaceChild(node, img)
    }
    for (const img of all(doc, 'img[src]')) img.setAttribute('src', localize(img.getAttribute('src')))
    for (const a of all(doc, 'a[href]:not([data-original])')) a.setAttribute('href', localize(a.getAttribute('href')))
    const html = `<html><body><span id="title-text">${escapeHtml(page.title)}</span>${doc.querySelector('#main-content').outerHTML}</body></html>`
    writeFileSync(join(dir, `${page.id}.html`), html)
  }

  let done = 0
  for (const [url, local] of downloads) {
    process.stderr.write(`\r${++done}/${downloads.size} pièces jointes…`)
    try {
      remote.set(local, url)
      if (!flags.refetch && existsSync(join(resolve(output), ASSETS, local.replace(/^attachments\//, '')))) {
        kept.add(local)
        continue
      }
      const res = await get(url)
      if (Number(res.headers.get('content-length') ?? 0) > maxBytes) {
        await res.body?.cancel()
        tooBig++
        continue
      }
      mkdirSync(dirname(join(dir, local)), { recursive: true })
      writeFileSync(join(dir, local), Buffer.from(await res.arrayBuffer()))
    } catch {
      failed++ // signalé plus bas comme fichier manquant, page par page
    }
  }
  if (downloads.size) process.stderr.write('\n')
  if (tooBig) console.warn(`! ${tooBig} pièces jointes de plus de ${flags['max-size'] ?? 20} Mo non copiées (lien vers Confluence conservé)`)
  if (kept.size) console.warn(`  ${kept.size} pièces jointes déjà présentes, non retéléchargées (--refetch pour forcer)`)
  if (unknownMacros) console.warn(`! ${unknownMacros} macros sans équivalent, remplacées par un lien vers la page d'origine`)
  if (failed) console.warn(`! ${failed} pièces jointes n'ont pas pu être téléchargées`)

  // 3. index.html : la hiérarchie, reconstruite à partir du parent de chaque page.
  const children = new Map()
  for (const page of pages) {
    const parent = page.ancestors?.at(-1)?.id
    const key = parent && byId.has(parent) ? parent : ''
    children.set(key, [...(children.get(key) ?? []), page])
  }
  const list = (key) => {
    const items = (children.get(key) ?? []).sort((a, b) => a.title.localeCompare(b.title))
    return items.length ? `<ul>${items.map((p) => `<li><a href="${p.id}.html">${escapeHtml(p.title)}</a>${list(p.id)}</li>`).join('')}</ul>` : ''
  }
  writeFileSync(join(dir, 'index.html'), `<html><body>${list('')}</body></html>`)
}

// ---------------------------------------------------------------- lecture de l'export

let tmp = null
let root
if (flags.api) {
  root = tmp = mkdtempSync(join(tmpdir(), 'weld-confluence-'))
  try {
    await fetchSpace(flags.api, flags.space, tmp)
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true })
    console.error(`\nÉchec de la lecture de Confluence : ${e.cause?.message || e.message}`)
    process.exit(1)
  }
} else {
  root = resolve(input)
  if (statSync(root).isFile()) {
    tmp = mkdtempSync(join(tmpdir(), 'weld-confluence-'))
    execFileSync('unzip', ['-q', root, '-d', tmp])
    root = tmp
  }
}

/** Le zip contient en général un dossier au nom de l'espace : on cherche celui qui contient index.html. */
function findExport(dir, depth = 0) {
  if (existsSync(join(dir, 'index.html'))) return dir
  if (depth >= 3) return null
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const found = entry.isDirectory() ? findExport(join(dir, entry.name), depth + 1) : null
    if (found) return found
  }
  return null
}

const src = findExport(root)
if (!src) {
  console.error("index.html introuvable : ce n'est pas un export HTML Confluence.")
  process.exit(1)
}

const parse = (file) => domino.createDocument(readFileSync(join(src, file), 'utf8'))

// ---------------------------------------------------------------- arborescence

/** @typedef {{ file: string, title: string, children: Page[], path?: string }} Page */

const htmlFiles = new Set(readdirSync(src).filter((f) => f.endsWith('.html') && f !== 'index.html'))

/** index.html liste les pages en <ul> imbriqués : c'est la seule trace de la hiérarchie. */
function readTree(ul) {
  const pages = []
  for (const li of kids(ul)) {
    if (li.tagName !== 'LI') continue
    const link = kids(li).find((c) => c.tagName === 'A')
    const file = link && decode(link.getAttribute('href') ?? '')
    const children = kids(li).filter((c) => c.tagName === 'UL').flatMap(readTree)
    if (file && htmlFiles.has(file)) pages.push({ file, title: text(link), children })
    else pages.push(...children)
  }
  return pages
}

const index = parse('index.html')
const lists = all(index, 'ul').filter((ul) => !inside(ul, 'UL'))
let tree = lists.flatMap(readTree)

// La page d'accueil de l'espace contient tout le reste : elle devient index.md et ses enfants remontent d'un niveau.
const home = tree.length === 1 && tree[0].children.length ? tree[0] : null
const top = home ? [...home.children] : tree

const listed = new Set()
const walk = (pages, fn) => pages.forEach((p) => (fn(p), walk(p.children, fn)))
walk(tree, (p) => listed.add(p.file))
for (const file of htmlFiles) {
  if (!listed.has(file)) top.push({ file, title: '', children: [] }) // page absente de l'index
}

function slug(title) {
  const s = title
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
  return s || 'page'
}

/** Une page avec des enfants devient `page.md` + un dossier `page/`. */
function assignPaths(pages, dir) {
  const used = new Set()
  for (const p of pages) {
    let name = slug(p.title || p.file.replace(/(_\d+)?\.html$/, ''))
    for (let i = 2; used.has(name); i++) name = `${name.replace(/-\d+$/, '')}-${i}`
    used.add(name)
    p.path = posix.join(dir, `${name}.md`)
    assignPaths(p.children, posix.join(dir, name))
  }
}

assignPaths(top, '')
if (home) home.path = top.some((p) => p.path === 'index.md') ? 'accueil.md' : 'index.md'

/** @type {Set<Page>} */
const pages = new Set(home ? [home] : [])
walk(top, (p) => pages.add(p))
/** @type {Map<string, Page>} */
const byFile = new Map()
for (const p of pages) byFile.set(p.file, p)

// ---------------------------------------------------------------- conversion

const assets = new Map() // chemin dans l'export -> chemin dans la sortie
const warnings = []

function relative(fromPage, target) {
  return encodePath(posix.relative(posix.dirname(fromPage), target))
}

/** Réécrit une URL de l'export (page ou pièce jointe) en chemin relatif à la page Markdown. */
function rewrite(url, page) {
  if (!url || /^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(url)) return url
  const [rawPath, anchor] = url.split('#')
  const path = decode(rawPath.split('?')[0])
  const target = byFile.get(path)
  if (target) return relative(page.path, target.path)
  if (path.startsWith('attachments/') || path.startsWith('images/')) {
    if (!existsSync(join(src, path)) && !kept.has(path)) {
      if (remote.has(path)) return remote.get(path)
      warnings.push(`${page.path} : fichier manquant dans l'export (${path})`)
      return url
    }
    if (!assets.has(path)) assets.set(path, posix.join(ASSETS, path.replace(/^attachments\//, '')))
    return relative(page.path, assets.get(path))
  }
  return anchor ? `#${anchor}` : url
}

const PANELS = { information: 'Info', note: 'Note', warning: 'Attention', tip: 'Astuce' }

function convert(page) {
  const doc = parse(page.file)
  if (!page.title) page.title = text(doc.querySelector('#title-text')).replace(/^.*? : /, '') || page.file
  const main = doc.querySelector('#main-content') ?? doc.body

  // Éléments propres à l'affichage Confluence, sans équivalent Markdown.
  for (const el of all(main, 'script, style, .toc-macro, .hidden, .expand-control, .plugin_pagetree, .recently-updated')) el.parentNode.removeChild(el)
  // Icônes décoratives (types et priorités Jira, avatars, images cassées) : on ne garde que leur libellé.
  for (const img of all(main, 'img')) {
    if (/\$(statusIcon|iconUrl)|\/secure\/viewavatar|\/images\/icons\/|placeholder\/error/.test(img.getAttribute('src') ?? '')) img.setAttribute('class', 'emoticon')
  }
  for (const img of all(main, 'img.emoticon')) img.parentNode.replaceChild(doc.createTextNode(img.getAttribute('alt') ?? ''), img)
  for (const img of all(main, 'img')) img.setAttribute('src', rewrite(img.getAttribute('src'), page))
  for (const a of all(main, 'a[href]')) a.setAttribute('href', rewrite(a.getAttribute('href'), page))

  const turndown = new TurndownService({
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '*',
  })
  turndown.use(gfm)

  // Turndown met trois espaces après les puces : on revient à l'indentation Markdown habituelle.
  turndown.addRule('listItem', {
    filter: 'li',
    replacement(content, node, options) {
      const parent = node.parentNode
      let prefix = `${options.bulletListMarker} `
      if (parent.nodeName === 'OL') {
        const start = Number(parent.getAttribute('start') ?? 1)
        prefix = `${start + kids(parent).indexOf(node)}. `
      }
      const body = content.replace(/^\n+/, '').replace(/\n+$/, '').replace(/\n/g, `\n${' '.repeat(prefix.length)}`)
      return `${prefix}${body}${node.nextSibling ? '\n' : ''}`
    },
  })

  // Macro « code » : <pre data-syntaxhighlighter-params="brush: java; ...">
  turndown.addRule('confluenceCode', {
    filter: (node) => node.nodeName === 'PRE',
    replacement(_, node) {
      const lang = /brush:\s*([\w#+-]+)/.exec(node.getAttribute('data-syntaxhighlighter-params') ?? '')?.[1] ?? ''
      const code = node.textContent.replace(/\n+$/, '')
      const fence = '`'.repeat(Math.max(3, ...(code.match(/`+/g) ?? []).map((m) => m.length + 1)))
      return `\n\n${fence}${lang === 'plain' || lang === 'text' ? '' : lang}\n${code}\n${fence}\n\n`
    },
  })

  // Macros info / note / avertissement / astuce -> citation avec un libellé.
  turndown.addRule('confluencePanel', {
    filter: (node) => node.nodeName === 'DIV' && /\bconfluence-information-macro\b/.test(node.className),
    replacement(_, node) {
      const kind = /confluence-information-macro-(information|note|warning|tip)/.exec(node.className)?.[1]
      const body = node.querySelector('.confluence-information-macro-body') ?? node
      const content = turndown.turndown(body.innerHTML).trim()
      return `\n\n${`**${PANELS[kind] ?? 'Info'} :** ${content}`.replace(/^/gm, '> ')}\n\n`
    },
  })

  const body = turndown.turndown(main.innerHTML).trim()
  // Beaucoup de pages répètent leur titre en premier titre du contenu : on n'en garde qu'un.
  const first = /^#\s+(.+)\n?/.exec(body)
  const same = (a, b) => a.replace(/[\\\s]/g, '').toLowerCase() === b.replace(/[\\\s]/g, '').toLowerCase()
  const rest = first && same(first[1], page.title) ? body.slice(first[0].length).trim() : body
  return `# ${page.title}\n\n${rest}\n`.replace(/\n{3,}/g, '\n\n')
}

// ---------------------------------------------------------------- écriture

const out = resolve(output)
let written = 0
let skipped = 0

function write(path, produce) {
  const target = join(out, path)
  if (existsSync(target) && !force) {
    skipped++
    warnings.push(`${path} existe déjà : ignoré (relancez avec --force pour écraser)`)
    return
  }
  mkdirSync(dirname(target), { recursive: true })
  produce(target)
  written++
}

for (const page of pages) {
  try {
    const markdown = convert(page)
    write(page.path, (target) => writeFileSync(target, markdown))
  } catch (e) {
    warnings.push(`${page.file} : conversion impossible (${e.message})`)
  }
}
for (const [from, to] of assets) if (!kept.has(from)) write(to, (target) => copyFileSync(join(src, from), target))

if (tmp) rmSync(tmp, { recursive: true, force: true })

for (const w of warnings) console.warn(`! ${w}`)
console.log(`${byFile.size} pages et ${assets.size} pièces jointes trouvées dans « ${flags.space ?? basename(src)} ».`)
console.log(`${written} fichiers écrits dans ${out}${skipped ? `, ${skipped} ignorés` : ''}.`)
