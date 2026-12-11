<script setup lang="ts">
import { nextTick, onBeforeUnmount, watch } from 'vue'
import { EditorContent, useEditor } from '@tiptap/vue-3'
import { mergeAttributes } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import { TableKit } from '@tiptap/extension-table'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { Placeholder } from '@tiptap/extensions'
import Image from '@tiptap/extension-image'
import Icon, { type IconName } from './Icon.vue'

const props = defineProps<{ modelValue: string; source: boolean; path: string; find?: { term: string } | null }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

// Le front matter YAML n'est pas éditable en WYSIWYG : on le met de côté et on le recolle tel quel.
function split(markdown: string): [frontmatter: string, body: string] {
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(markdown)
  return m ? [m[0], markdown.slice(m[0].length)] : ['', markdown]
}

/** Chemin dans le dépôt d'une référence relative à la page ouverte ; null pour une URL externe ou une ancre. */
function repoPath(ref: string): string | null {
  if (!ref || /^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref)) return null
  let decoded = ref.split(/[?#]/)[0]
  try {
    decoded = decodeURIComponent(decoded)
  } catch {}
  const parts = decoded.startsWith('/') ? [] : props.path.split('/').slice(0, -1)
  for (const part of decoded.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return parts.join('/')
}

/** Les fichiers du dépôt sont référencés en relatif dans le Markdown ; on les sert via l'API pour l'affichage. */
function assetUrl(src: string): string {
  const target = repoPath(src)
  return target === null ? src : `/api/raw?path=${encodeURIComponent(target)}`
}

/**
 * Clic sur un lien : une page du dépôt s'ouvre dans Weld (les liens sont relatifs à la page courante,
 * pas à l'adresse du site), une pièce jointe ou une adresse externe dans un nouvel onglet.
 */
function follow(event: MouseEvent) {
  const href = (event.target as Element).closest('a[href]')?.getAttribute('href')
  if (!href || event.button !== 0) return
  event.preventDefault()
  const target = repoPath(href)
  if (target === null) {
    if (!href.startsWith('#')) window.open(href, '_blank', 'noopener')
  } else if (!target.endsWith('.md')) window.open(assetUrl(href), '_blank')
  else if (event.metaKey || event.ctrlKey) window.open(`#/${target}`, '_blank')
  else location.hash = `#/${target}`
}

const RepoImage = Image.extend({
  renderHTML({ HTMLAttributes }) {
    const attrs = mergeAttributes(this.options.HTMLAttributes, HTMLAttributes)
    return ['img', { ...attrs, src: assetUrl(attrs.src) }]
  },
})

let frontmatter = ''
let lastEmitted: string | null = null

const editor = useEditor({
  extensions: [
    // L'ouverture au clic est gérée par `follow`, qui résout les liens relatifs.
    StarterKit.configure({ link: { openOnClick: false } }),
    Markdown,
    TableKit,
    TaskList,
    TaskItem.configure({ nested: true }),
    RepoImage.configure({ inline: true }),
    Placeholder.configure({ placeholder: 'Écrivez ici, ou tapez # pour un titre…' }),
  ],
  content: '',
  onUpdate({ editor }) {
    lastEmitted = frontmatter + editor.getMarkdown().replace(/\n*$/, '\n')
    emit('update:modelValue', lastEmitted)
  },
})

// Le Markdown n'est réécrit par l'éditeur que si l'utilisateur modifie la page :
// charger un document ne déclenche aucune mise à jour.
watch(
  () => [props.modelValue, editor.value] as const,
  ([value, ed]) => {
    if (!ed || value === lastEmitted) return
    lastEmitted = value
    const [fm, body] = split(value)
    frontmatter = fm
    ed.commands.setContent(body, { contentType: 'markdown', emitUpdate: false })
    nextTick(reveal)
  },
  { immediate: true },
)

const fold = (text: string) => text.replace(/[\u00C0-\u024F]/g, (c) => c.normalize('NFD')[0]).toLowerCase()

/** Sélectionne la première occurrence du terme cherché et la fait défiler à l'écran. */
function reveal() {
  const ed = editor.value
  const term = props.find?.term
  if (!ed || !term || props.source) return
  let range: { from: number; to: number } | null = null
  ed.state.doc.descendants((node, pos) => {
    if (range) return false
    const at = node.isText ? fold(node.text ?? '').indexOf(term) : -1
    if (at >= 0) range = { from: pos + at, to: pos + at + term.length }
  })
  if (!range) return
  ed.chain().focus().setTextSelection(range).run()
  const dom = ed.view.domAtPos((range as { from: number }).from).node
  ;(dom instanceof Element ? dom : dom.parentElement)?.scrollIntoView({ block: 'center' })
}

watch(() => props.find, reveal)

onBeforeUnmount(() => editor.value?.destroy())

function link() {
  const ed = editor.value!
  const url = window.prompt('Adresse du lien', ed.getAttributes('link').href ?? 'https://')
  if (url === null) return
  if (url === '') ed.chain().focus().unsetLink().run()
  else ed.chain().focus().extendMarkRange('link').setLink({ href: url }).run()
}

const run = () => editor.value!.chain().focus()

interface Tool {
  icon: IconName
  title: string
  active?: string
  action: () => void
}

const groups: Tool[][] = [
  [
    { icon: 'bold', title: 'Gras', active: 'bold', action: () => run().toggleBold().run() },
    { icon: 'italic', title: 'Italique', active: 'italic', action: () => run().toggleItalic().run() },
    { icon: 'strike', title: 'Barré', active: 'strike', action: () => run().toggleStrike().run() },
    { icon: 'code', title: 'Code', active: 'code', action: () => run().toggleCode().run() },
    { icon: 'link', title: 'Lien', active: 'link', action: link },
  ],
  [
    { icon: 'list', title: 'Liste à puces', active: 'bulletList', action: () => run().toggleBulletList().run() },
    { icon: 'listOrdered', title: 'Liste numérotée', active: 'orderedList', action: () => run().toggleOrderedList().run() },
    { icon: 'tasks', title: 'Liste de tâches', active: 'taskList', action: () => run().toggleTaskList().run() },
  ],
  [
    { icon: 'quote', title: 'Citation', active: 'blockquote', action: () => run().toggleBlockquote().run() },
    { icon: 'codeBlock', title: 'Bloc de code', active: 'codeBlock', action: () => run().toggleCodeBlock().run() },
    { icon: 'table', title: 'Tableau', action: () => run().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
  ],
]
</script>

<template>
  <textarea
    v-if="source"
    class="source"
    spellcheck="false"
    :value="modelValue"
    @input="emit('update:modelValue', ($event.target as HTMLTextAreaElement).value)"
  ></textarea>
  <div v-else-if="editor" class="wysiwyg">
    <div class="toolbar">
      <div class="tools">
        <button
          v-for="l in [1, 2, 3] as const"
          :key="l"
          class="tool text"
          :class="{ on: editor.isActive('heading', { level: l }) }"
          :title="`Titre ${l}`"
          @click="run().toggleHeading({ level: l }).run()"
        >
          H{{ l }}
        </button>
        <template v-for="(group, i) in groups" :key="i">
          <span class="sep"></span>
          <button
            v-for="tool in group"
            :key="tool.icon"
            class="tool"
            :class="{ on: tool.active && editor.isActive(tool.active) }"
            :title="tool.title"
            :aria-label="tool.title"
            @click="tool.action"
          >
            <Icon :name="tool.icon" />
          </button>
        </template>
      </div>
    </div>
    <EditorContent :editor="editor" class="prose" @click="follow" />
  </div>
</template>
