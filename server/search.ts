// Recherche plein texte sur les pages publiées. L'index tient en mémoire et se
// reconstruit dès que `main` change (publication dans l'interface ou push git).
import { allPages, mainSha } from './git.ts'

interface Doc {
  path: string
  title: string
  text: string
  /** Versions « pliées » (minuscules, sans accents), de même longueur que l'original. */
  folded: string
  foldedPath: string
  foldedTitle: string
  foldedHeadings: string
}

export interface SearchResult {
  path: string
  title: string
  snippets: string[]
}

/** Minuscules sans accents, caractère par caractère pour conserver les positions. */
export function fold(text: string): string {
  return text.replace(/[\u00C0-\u024F]/g, (c) => c.normalize('NFD')[0]).toLowerCase()
}

let index: { sha: string; docs: Doc[] } | null = null
let building: Promise<void> | null = null

async function ensureIndex(): Promise<Doc[]> {
  const sha = await mainSha()
  if (index?.sha !== sha) {
    building ??= allPages()
      .then(({ sha, pages }) => {
        const docs = pages.map(({ path, content }) => {
          const text = content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
          const title = clean(/^#\s+(.+)$/m.exec(text)?.[1] ?? '').replace(/^#+\s*/, '') || path.split('/').at(-1)!.replace(/\.md$/, '')
          const headings = (text.match(/^#{1,6}\s.+$/gm) ?? []).join('\n')
          return {
            path,
            title,
            text,
            folded: fold(text),
            foldedPath: fold(path.replace(/\.md$/, '').replace(/[-_/]/g, ' ')),
            foldedTitle: fold(title),
            foldedHeadings: fold(headings),
          }
        })
        index = { sha, docs }
      })
      .finally(() => (building = null))
    await building
  }
  return index!.docs
}

/** Titre (premier titre de niveau 1) de chaque page publiée : c'est le nom affiché dans l'interface. */
export async function titles(): Promise<Map<string, string>> {
  return new Map((await ensureIndex()).map((doc) => [doc.path, doc.title]))
}

/** `"expression exacte" mot autre` -> termes pliés ; tous doivent être présents. */
function parse(query: string): string[] {
  const terms: string[] = []
  for (const m of query.matchAll(/"([^"]+)"|(\S+)/g)) {
    const term = fold((m[1] ?? m[2]).trim())
    if (term && !terms.includes(term)) terms.push(term)
  }
  return terms
}

function count(haystack: string, needle: string, max: number): number {
  let n = 0
  for (let i = haystack.indexOf(needle); i >= 0 && n < max; i = haystack.indexOf(needle, i + needle.length)) n++
  return n
}

/** Allège la syntaxe Markdown d'un extrait pour l'affichage. */
function clean(line: string): string {
  return line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/, '')
    .replace(/\\([^\w\s])/g, '$1')
    .replace(/[*`~]{1,3}|\b_{1,2}|_{1,2}\b/g, '')
    .replace(/\s*\|\s*/g, ' · ')
    .replace(/^[\s·]+|[\s·]+$/g, '')
    .replace(/\s+/g, ' ')
}

function snippets(doc: Doc, terms: string[]): string[] {
  const found: string[] = []
  const seenLines = new Set<number>()
  const seenTexts = new Set<string>()
  for (const term of terms) {
    let from = 0
    for (let n = 0; n < 8 && found.length < 3; n++) {
      const at = doc.folded.indexOf(term, from)
      if (at < 0) break
      const start = doc.folded.lastIndexOf('\n', at) + 1
      let end = doc.folded.indexOf('\n', at)
      if (end < 0) end = doc.text.length
      from = end
      if (seenLines.has(start)) continue
      seenLines.add(start)
      // Fenêtre d'environ 200 caractères autour de l'occurrence, coupée sur des espaces.
      let a = Math.max(start, at - 80)
      let b = Math.min(end, at + term.length + 120)
      if (a > start) a = doc.text.indexOf(' ', a) + 1 || a
      if (b < end) b = doc.text.lastIndexOf(' ', b) > at + term.length ? doc.text.lastIndexOf(' ', b) : b
      const text = clean(doc.text.slice(a, b))
      // Le titre est déjà affiché au-dessus des extraits (parfois précédé d'un numéro) ; pas de doublons non plus.
      const folded = fold(text)
      const isTitle = folded.includes(doc.foldedTitle) && folded.length <= doc.foldedTitle.length + 6
      if (text && !isTitle && !seenTexts.has(folded)) {
        seenTexts.add(folded)
        found.push(`${a > start ? '… ' : ''}${text}${b < end ? ' …' : ''}`)
      }
    }
  }
  return found
}

/** Position d'un terme dans un titre : au tout début, en début de mot, ou ailleurs. */
function titleScore(title: string, term: string): number {
  const at = title.indexOf(term)
  if (at < 0) return 0
  if (at === 0) return 40
  return /[\s\-_/.(]/.test(title[at - 1]) ? 25 : 12
}

/**
 * Deux recherches distinctes :
 * - `title` : retrouver une page par son nom (titre ou chemin) ;
 * - `content` : trouver un texte à l'intérieur des pages, avec extraits.
 */
export async function search(query: string, mode: 'title' | 'content'): Promise<{ results: SearchResult[]; total: number }> {
  const terms = parse(query.slice(0, 200))
  if (!terms.length || (mode === 'content' && !terms.some((t) => t.length >= 2))) return { results: [], total: 0 }
  const docs = await ensureIndex()
  const scored: { doc: Doc; score: number }[] = []
  for (const doc of docs) {
    let score = 0
    for (const term of terms) {
      let s: number
      if (mode === 'title') {
        s = titleScore(doc.foldedTitle, term) || (doc.foldedPath.includes(term) ? 5 : 0)
        if (doc.foldedTitle === term) s += 40
      } else {
        const body = count(doc.folded, term, 10)
        s = body ? body + (doc.foldedTitle.includes(term) ? 20 : 0) + (doc.foldedHeadings.includes(term) ? 8 : 0) : 0
      }
      if (!s) {
        score = 0
        break
      }
      score += s
    }
    if (!score) continue
    // L'expression complète, telle que tapée, vaut plus que ses mots dispersés.
    if (terms.length > 1 && (mode === 'title' ? doc.foldedTitle : doc.folded).includes(terms.join(' '))) score += 15
    // À score égal sur un nom, la page la plus haute dans l'arborescence d'abord.
    if (mode === 'title') score -= doc.path.split('/').length * 0.1 + doc.title.length * 0.01
    scored.push({ doc, score })
  }
  scored.sort((a, b) => b.score - a.score || a.doc.path.localeCompare(b.doc.path))
  return {
    total: scored.length,
    results: scored
      .slice(0, 40)
      .map(({ doc }) => ({ path: doc.path, title: doc.title, snippets: mode === 'content' ? snippets(doc, terms) : [] })),
  }
}
