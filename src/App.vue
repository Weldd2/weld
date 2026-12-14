<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { api, ApiError, type SearchMode, type Commit, type Page, type PageFile, type User } from './api'
import AuthForm from './components/AuthForm.vue'
import Icon from './components/Icon.vue'
import Onboarding from './components/Onboarding.vue'
import PageEditor from './components/PageEditor.vue'
import SearchPalette from './components/SearchPalette.vue'
import TreeNode, { type Node } from './components/TreeNode.vue'

const ready = ref(false)
const needsSetup = ref(false)
const user = ref<User | null>(null)
const repoName = ref('docs.git')

const files = ref<PageFile[]>([])
const searching = ref<SearchMode | null>(null)
const fold = ref({ open: true })
/** Terme à retrouver dans la page qu'on vient d'ouvrir depuis la recherche. */
const find = ref<{ term: string } | null>(null)
let fromSearch = false
const path = ref('')
const page = ref<Page | null>(null)
const edited = ref('')
const source = ref(false)
const busy = ref(false)
const menu = ref(false)
const notice = ref('')
const conflict = ref<{ mine: string; theirs: string | null; head: string } | null>(null)

// Largeur de la colonne d'édition : préférence d'affichage propre à ce navigateur.
const WIDTHS = { normal: ['Standard', '808px'], wide: ['Large', '1200px'], full: ['Pleine', '100%'] } as const
type Width = keyof typeof WIDTHS
const width = ref<Width>('normal')
try {
  const saved = localStorage.getItem('weld.width')
  if (saved && saved in WIDTHS) width.value = saved as Width
} catch {}
function setWidth(w: Width) {
  width.value = w
  try {
    localStorage.setItem('weld.width', w)
  } catch {}
}

// Tutoriel d'accueil : proposé une fois par compte et par navigateur, rejouable depuis la barre latérale.
const touring = ref(false)
const tourKey = () => `weld.onboarded:${user.value?.username}`
function offerTour() {
  try {
    touring.value = !!user.value && !localStorage.getItem(tourKey())
  } catch {}
}
function replayTour() {
  searching.value = null
  dialog.value = null
  touring.value = true
}
function endTour() {
  touring.value = false
  try {
    localStorage.setItem(tourKey(), '1')
  } catch {}
}

const dirty = computed(() => page.value !== null && edited.value !== page.value.content)
const canPublish = computed(() => !!page.value && (dirty.value || page.value.draft || !page.value.published))
const cloneUrl = computed(() => `${location.origin}/git/${repoName.value}`)
// Fil d'Ariane : un niveau est cliquable quand une page porte le nom du dossier (dossier/ + dossier.md).
const crumbs = computed(() => {
  const parts = path.value.replace(/\.md$/, '').split('/')
  return parts.map((label, i) => {
    const target = `${parts.slice(0, i + 1).join('/')}.md`
    const linked = i < parts.length - 1 && files.value.some((f) => f.path === target)
    return { label: files.value.find((f) => f.path === target)?.title ?? label, href: linked ? `#/${target}` : undefined }
  })
})
const initials = computed(() =>
  (user.value?.name ?? '')
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase(),
)

const tree = computed(() => {
  const root: Node = { name: '', dir: '', children: [] }
  for (const f of files.value) {
    const parts = f.path.split('/')
    let node = root
    for (const part of parts.slice(0, -1)) {
      let dir = node.children.find((c) => c.dir && c.name === part)
      if (!dir) node.children.push((dir = { name: part, dir: node.dir ? `${node.dir}/${part}` : part, children: [] }))
      node = dir
    }
    node.children.push({ name: parts.at(-1)!, path: f.path, title: f.title, dir: '', draft: f.draft, children: [] })
  }
  const sort = (n: Node) => {
    // Une page `x.md` à côté d'un dossier `x/` forme un seul nœud : la page et ses sous-pages.
    for (const dir of n.children.filter((c) => c.dir)) {
      const i = n.children.findIndex((c) => !c.dir && c.name === `${dir.name}.md`)
      if (i >= 0) Object.assign(dir, { path: n.children[i].path, title: n.children[i].title, draft: n.children[i].draft }), n.children.splice(i, 1)
    }
    n.children.sort((a, b) => Number(!a.dir) - Number(!b.dir) || a.name.localeCompare(b.name))
    n.children.forEach(sort)
  }
  sort(root)
  return root.children
})

function openResult(target: string, term: string) {
  searching.value = null
  fromSearch = true
  find.value = term ? { term } : null
  if (target === path.value) fromSearch = false
  else location.hash = `#/${target}`
}

function flash(message: string) {
  notice.value = message
  setTimeout(() => notice.value === message && (notice.value = ''), 4000)
}

async function guard<T>(fn: () => Promise<T>): Promise<T | undefined> {
  busy.value = true
  try {
    return await fn()
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) user.value = null
    else flash((e as Error).message)
  } finally {
    busy.value = false
  }
}

const refreshTree = async () => (files.value = (await api.tree()).files)

function setPage(p: Page | null) {
  page.value = p
  edited.value = p?.content ?? ''
  conflict.value = null
}

async function open(target: string) {
  path.value = target
  if (!target) return setPage(null)
  await guard(async () => {
    if (files.value.some((f) => f.path === target)) return setPage(await api.page(target))
    // Page pas encore enregistrée : elle n'existera qu'au premier brouillon ou à la publication.
    const title = target.split('/').at(-1)!.replace(/\.md$/, '')
    setPage({ content: '', base: null, draft: false, published: false })
    edited.value = `# ${title}\n`
  })
}

const hashPath = () => decodeURIComponent(location.hash.replace(/^#\/?/, ''))

function onHashChange() {
  const target = hashPath()
  if (target === path.value) return
  if (!fromSearch) find.value = null
  fromSearch = false
  if (dirty.value && !confirm('Des modifications ne sont pas enregistrées. Quitter la page ?')) {
    location.hash = `#/${path.value}`
    return
  }
  open(target)
}

async function start() {
  await refreshTree()
  const target = hashPath() || (files.value.find((f) => f.path === 'index.md') ?? files.value[0])?.path || ''
  if (target !== hashPath()) history.replaceState(null, '', `#/${target}`)
  await open(target)
}

async function reload() {
  await refreshTree()
  if (files.value.some((f) => f.path === path.value)) setPage(await api.page(path.value))
  else {
    path.value = ''
    setPage(null)
    history.replaceState(null, '', '#/')
  }
}

const saveDraft = () =>
  guard(async () => {
    await api.saveDraft(path.value, edited.value)
    await reload()
    flash('Brouillon enregistré')
  })

const publish = (content = edited.value, base = page.value!.base) =>
  guard(async () => {
    try {
      await api.publish(path.value, content, base)
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        conflict.value = { mine: content, theirs: e.data.theirs, head: e.data.head }
        return
      }
      throw e
    }
    await reload()
    flash('Page publiée')
  })

const keepTheirs = () =>
  guard(async () => {
    if (page.value!.draft) await api.discard(path.value)
    await reload()
  })

const discard = () =>
  guard(async () => {
    if (!confirm('Abandonner vos modifications et revenir à la version publiée ?')) return
    if (page.value!.draft) await api.discard(path.value)
    await reload()
  })

const remove = () =>
  guard(async () => {
    if (!confirm(`Supprimer définitivement « ${path.value} » ?`)) return
    await api.remove(path.value)
    await reload()
  })

// ------------------------------------------------------------ dialogues

const dialog = ref<'new' | 'rename' | 'import' | 'history' | 'users' | null>(null)
const pathInput = ref('')
const importFiles = ref<File[]>([])
const commits = ref<Commit[]>([])
const revision = ref<{ sha: string; content: string } | null>(null)
const users = ref<User[]>([])
const newUser = reactive({ username: '', name: '', email: '', password: '' })

const currentDir = () => (path.value.includes('/') ? path.value.slice(0, path.value.lastIndexOf('/') + 1) : '')

const normalize = (p: string) => {
  const clean = p.trim().replace(/^\/+/, '').replace(/\s*\/\s*/g, '/').replace(/\.markdown$/, '.md')
  return clean && !clean.endsWith('.md') ? `${clean}.md` : clean
}

function ask(kind: 'new' | 'rename' | 'import') {
  pathInput.value = kind === 'rename' ? path.value : currentDir()
  importFiles.value = []
  dialog.value = kind
}

async function submitPath() {
  const target = normalize(pathInput.value)
  if (!target) return
  if (dialog.value === 'new') {
    if (files.value.some((f) => f.path === target)) return flash('Cette page existe déjà')
    dialog.value = null
    location.hash = `#/${target}`
  } else {
    await guard(async () => {
      await api.rename(path.value, target)
      dialog.value = null
      path.value = target
      history.replaceState(null, '', `#/${target}`)
      await reload()
    })
  }
}

const submitImport = () =>
  guard(async () => {
    const dir = pathInput.value.trim().replace(/^\/+|\/+$/g, '')
    let imported = 0
    const skipped: string[] = []
    for (const file of importFiles.value) {
      const target = normalize(dir ? `${dir}/${file.name}` : file.name)
      if (files.value.some((f) => f.path === target)) {
        skipped.push(file.name)
        continue
      }
      try {
        await api.publish(target, await file.text(), null)
        imported++
      } catch {
        skipped.push(file.name)
      }
    }
    dialog.value = null
    await refreshTree()
    const s = (n: number) => (n > 1 ? 's' : '')
    flash(
      `${imported} page${s(imported)} importée${s(imported)}` +
        (skipped.length ? `, ${skipped.length} ignorée${s(skipped.length)} (déjà existante ou invalide)` : ''),
    )
  })

const showHistory = () =>
  guard(async () => {
    commits.value = (await api.history(path.value)).commits
    revision.value = null
    dialog.value = 'history'
  })

const showRevision = (sha: string) =>
  guard(async () => {
    revision.value = { sha, content: (await api.revision(path.value, sha)).content }
  })

function restore() {
  edited.value = revision.value!.content
  dialog.value = null
  flash('Version restaurée dans l’éditeur : enregistrez ou publiez pour la conserver')
}

const showUsers = () =>
  guard(async () => {
    users.value = (await api.users()).users
    dialog.value = 'users'
  })

const addUser = () =>
  guard(async () => {
    await api.addUser(newUser)
    Object.assign(newUser, { username: '', name: '', email: '', password: '' })
    users.value = (await api.users()).users
  })

const deleteUser = (username: string) =>
  guard(async () => {
    await api.deleteUser(username)
    users.value = (await api.users()).users
  })

async function copyClone() {
  await navigator.clipboard.writeText(`git clone ${cloneUrl.value}`)
  flash('Commande copiée')
}

async function logout() {
  await api.logout()
  touring.value = false
  user.value = null
}

async function onAuth(u: User) {
  user.value = u
  needsSetup.value = false
  await guard(start)
  offerTour()
}

const formatDate = (iso: string) => new Date(iso).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })

function onKey(e: KeyboardEvent) {
  // ⌘K : aller à une page par son nom ; ⌘⇧F : chercher dans le contenu.
  const mod = e.metaKey || e.ctrlKey
  const wanted = mod && e.key.toLowerCase() === 'k' ? 'title' : mod && e.shiftKey && e.key.toLowerCase() === 'f' ? 'content' : null
  if (wanted && user.value) {
    e.preventDefault()
    searching.value = searching.value === wanted ? null : wanted
  }
  if (e.key === 'Escape') {
    searching.value = null
    menu.value = false
    dialog.value = null
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 's') {
    e.preventDefault()
    if (dirty.value && !busy.value && !conflict.value) saveDraft()
  }
}

onMounted(async () => {
  const me = await api.me()
  needsSetup.value = me.needsSetup
  user.value = me.user
  repoName.value = me.repo
  ready.value = true
  window.addEventListener('hashchange', onHashChange)
  window.addEventListener('keydown', onKey)
  window.addEventListener('click', () => (menu.value = false))
  window.addEventListener('beforeunload', (e) => dirty.value && e.preventDefault())
  if (me.user) {
    await guard(start)
    offerTour()
  }
})
</script>

<template>
  <template v-if="ready">
    <AuthForm v-if="!user" :setup="needsSetup" @done="onAuth" />

    <div v-else class="layout">
      <aside class="sidebar">
        <header>
          <a class="brand" href="#/"><span class="mark"></span>Weld</a>
          <button
            class="icon-btn"
            :title="fold.open ? 'Replier tous les dossiers' : 'Déplier tous les dossiers'"
            @click="fold = { open: !fold.open }"
          >
            <Icon :name="fold.open ? 'foldAll' : 'unfoldAll'" />
          </button>
          <button class="icon-btn" title="Importer des fichiers Markdown" data-tour="create" @click="ask('import')"><Icon name="upload" /></button>
          <button class="icon-btn" title="Nouvelle page" data-tour="create" @click="ask('new')"><Icon name="plus" /></button>
        </header>
        <div class="search-row">
          <button class="search" data-tour="search" title="Rechercher une page ou dans le contenu" @click="searching = 'title'">
            <Icon name="search" />
            <span>Rechercher…</span>
            <kbd>⌘K</kbd>
          </button>
        </div>
        <nav data-tour="tree">
          <ul class="tree">
            <TreeNode v-for="node in tree" :key="node.name" :node="node" :current="path" :depth="0" :fold="fold" />
          </ul>
        </nav>
        <footer>
          <button class="clone" data-tour="clone" title="Copier la commande de clonage" @click="copyClone">
            <span class="clone-label">Travailler en local<Icon name="copy" /></span>
            <code class="ellipsis">git clone {{ cloneUrl }}</code>
          </button>
          <div class="account">
            <span class="avatar">{{ initials }}</span>
            <span class="ellipsis">{{ user.name }}</span>
            <button class="icon-btn" title="Revoir la visite guidée" @click="replayTour"><Icon name="help" /></button>
            <button v-if="user.admin" class="icon-btn" title="Comptes" @click="showUsers"><Icon name="users" /></button>
            <button class="icon-btn" title="Se déconnecter" @click="logout"><Icon name="logout" /></button>
          </div>
        </footer>
      </aside>

      <main v-if="page" class="page" :style="{ '--content-width': WIDTHS[width][1] }">
        <header class="pagebar">
          <div class="crumbs">
            <template v-for="(part, i) in crumbs" :key="i">
              <span v-if="i" class="slash">/</span>
              <a v-if="part.href" :href="part.href" class="ellipsis crumb-link">{{ part.label }}</a>
              <span v-else class="ellipsis" :class="{ leaf: i === crumbs.length - 1 }">{{ part.label }}</span>
            </template>
            <span v-if="!page.published" class="badge">Non publiée</span>
            <span v-else-if="page.draft" class="badge">Brouillon</span>
            <span v-if="dirty" class="unsaved" title="Modifications non enregistrées"></span>
          </div>
          <div class="actions">
            <div class="segmented" role="group" aria-label="Mode d'édition" data-tour="modes">
              <button :class="{ on: !source }" @click="source = false">Visuel</button>
              <button :class="{ on: source }" @click="source = true">Markdown</button>
            </div>
            <div class="menu-wrap">
              <button class="icon-btn" title="Autres actions" data-tour="more" aria-label="Autres actions" @click.stop="menu = !menu">
                <Icon name="more" />
              </button>
              <div v-if="menu" class="menu">
                <div class="menu-row" @click.stop>
                  <span>Largeur</span>
                  <div class="segmented" role="group" aria-label="Largeur de la page">
                    <button v-for="(w, key) in WIDTHS" :key="key" :class="{ on: width === key }" @click="setWidth(key)">
                      {{ w[0] }}
                    </button>
                  </div>
                </div>
                <hr />
                <button :disabled="!page.published" @click="showHistory"><Icon name="history" />Historique</button>
                <button :disabled="!page.published || dirty || page.draft" @click="ask('rename')">
                  <Icon name="edit" />Renommer
                </button>
                <button :disabled="!(dirty || page.draft)" @click="discard"><Icon name="undo" />Abandonner les modifications</button>
                <hr />
                <button class="danger" :disabled="!page.published" @click="remove"><Icon name="trash" />Supprimer</button>
              </div>
            </div>
            <button :disabled="busy || !dirty" title="⌘S" data-tour="publish" @click="saveDraft">Enregistrer le brouillon</button>
            <button class="primary" :disabled="busy || !canPublish" data-tour="publish" @click="publish()">Publier</button>
          </div>
        </header>

        <section v-if="conflict" class="conflict">
          <h2>Conflit de publication</h2>
          <p class="muted">
            Cette page a été modifiée par quelqu'un d'autre depuis que vous l'avez ouverte, et les deux versions
            ne peuvent pas être fusionnées automatiquement. Reportez à droite ce que vous voulez garder, puis publiez.
          </p>
          <div class="versions">
            <label>
              Version publiée
              <textarea readonly :value="conflict.theirs ?? '(page supprimée)'"></textarea>
            </label>
            <label>
              Votre version
              <textarea v-model="conflict.mine" spellcheck="false"></textarea>
            </label>
          </div>
          <div class="actions">
            <button @click="conflict = null">Retour à l'éditeur</button>
            <button :disabled="busy" @click="keepTheirs">Garder la version publiée</button>
            <button class="primary" :disabled="busy" @click="publish(conflict.mine, conflict.head)">
              Publier ma version
            </button>
          </div>
        </section>
        <PageEditor v-else :key="path" v-model="edited" :source="source" :path="path" :find="find" />
      </main>
      <main v-else class="page empty">
        <span class="mark big"></span>
        <h2>Aucune page ouverte</h2>
        <p class="muted">Choisissez une page dans la barre latérale, ou commencez-en une nouvelle.</p>
        <div class="actions">
          <button @click="ask('import')"><Icon name="upload" />Importer du Markdown</button>
          <button class="primary" @click="ask('new')"><Icon name="plus" />Nouvelle page</button>
        </div>
      </main>
    </div>

    <div v-if="dialog" class="overlay" @click.self="dialog = null">
      <form v-if="dialog === 'new' || dialog === 'rename'" class="card" @submit.prevent="submitPath">
        <h2>{{ dialog === 'new' ? 'Nouvelle page' : 'Renommer la page' }}</h2>
        <label>
          Chemin dans le dépôt
          <input v-model="pathInput" placeholder="guides/installation.md" required autofocus />
        </label>
        <p class="muted hint">
          {{ dialog === 'new' ? 'Les dossiers sont créés automatiquement.' : 'Le renommage est publié immédiatement.' }}
        </p>
        <div class="actions">
          <button type="button" @click="dialog = null">Annuler</button>
          <button class="primary" :disabled="busy">{{ dialog === 'new' ? 'Créer' : 'Renommer' }}</button>
        </div>
      </form>

      <form v-else-if="dialog === 'import'" class="card" @submit.prevent="submitImport">
        <h2>Importer des fichiers Markdown</h2>
        <label>
          Fichiers .md
          <input
            type="file"
            accept=".md,.markdown,text/markdown"
            multiple
            required
            @change="importFiles = Array.from(($event.target as HTMLInputElement).files ?? [])"
          />
        </label>
        <label>
          Dossier de destination
          <input v-model="pathInput" placeholder="racine du dépôt" />
        </label>
        <p class="muted hint">
          Les pages sont publiées directement. Celles qui existent déjà sont ignorées. Pour un import en masse
          avec images, clonez le dépôt et poussez les fichiers.
        </p>
        <div class="actions">
          <button type="button" @click="dialog = null">Annuler</button>
          <button class="primary" :disabled="busy || !importFiles.length">
            Importer{{ importFiles.length ? ` (${importFiles.length})` : '' }}
          </button>
        </div>
      </form>

      <div v-else-if="dialog === 'history'" class="card wide">
        <h2>Historique de {{ path }}</h2>
        <div class="history">
          <ul>
            <li v-for="c in commits" :key="c.sha">
              <button class="tree-item commit" :class="{ active: revision?.sha === c.sha }" @click="showRevision(c.sha)">
                <span class="ellipsis">{{ c.subject }}</span>
                <small class="muted ellipsis">{{ c.author }} · {{ formatDate(c.date) }}</small>
              </button>
            </li>
          </ul>
          <pre v-if="revision">{{ revision.content }}</pre>
          <p v-else class="muted placeholder">Choisissez une version pour l'afficher.</p>
        </div>
        <div class="actions">
          <button @click="dialog = null">Fermer</button>
          <button class="primary" :disabled="!revision" @click="restore">Restaurer dans l'éditeur</button>
        </div>
      </div>

      <div v-else class="card wide">
        <h2>Comptes</h2>
        <table class="users">
          <tbody>
            <tr v-for="u in users" :key="u.username">
              <td><strong>{{ u.username }}</strong></td>
              <td>{{ u.name }}</td>
              <td class="muted">{{ u.email }}</td>
              <td class="right">
                <span v-if="u.admin" class="badge plain">admin</span>
                <button v-else class="icon-btn" title="Supprimer ce compte" @click="deleteUser(u.username)">
                  <Icon name="trash" />
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <form class="adduser" @submit.prevent="addUser">
          <input v-model="newUser.username" placeholder="identifiant" aria-label="Identifiant" required />
          <input v-model="newUser.name" placeholder="nom affiché" aria-label="Nom affiché" />
          <input v-model="newUser.email" type="email" placeholder="e-mail" aria-label="E-mail" />
          <input
            v-model="newUser.password"
            type="password"
            placeholder="mot de passe"
            aria-label="Mot de passe"
            autocomplete="new-password"
            required
          />
          <button class="primary" :disabled="busy">Ajouter</button>
        </form>
        <div class="actions"><button @click="dialog = null">Fermer</button></div>
      </div>
    </div>

    <SearchPalette v-if="searching" :key="searching" :initial-mode="searching" @close="searching = null" @select="openResult" />

    <Onboarding v-if="touring && user" :name="user.name" @close="endTour" />

    <div v-if="notice" class="toast" role="status">{{ notice }}</div>
  </template>
</template>
