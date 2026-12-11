<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
import { api, type SearchMode, type SearchResult } from '../api'
import Icon from './Icon.vue'

const props = defineProps<{ initialMode: SearchMode }>()
const emit = defineEmits<{ close: []; select: [path: string, term: string] }>()

const mode = ref<SearchMode>(props.initialMode)
const MODES = {
  title: { label: 'Pages', placeholder: 'Aller à une page…' },
  content: { label: 'Contenu', placeholder: 'Chercher dans le texte des pages…' },
} as const

const query = ref('')
const results = ref<SearchResult[]>([])
const total = ref(0)
const active = ref(0)
const state = ref<'idle' | 'loading' | 'done' | 'error'>('idle')
const input = ref<HTMLInputElement>()
const list = ref<HTMLElement>()

/** Même pliage que le serveur : minuscules sans accents, longueur conservée. */
const fold = (text: string) => text.replace(/[À-ɏ]/g, (c) => c.normalize('NFD')[0]).toLowerCase()

const terms = () =>
  [...query.value.matchAll(/"([^"]+)"|(\S+)/g)].map((m) => fold((m[1] ?? m[2]).trim())).filter((t) => t.length > 0)

/** Découpe un texte en segments, en marquant les occurrences des termes cherchés. */
function highlight(text: string): { text: string; hit: boolean }[] {
  const folded = fold(text)
  const marks = new Array<boolean>(text.length).fill(false)
  for (const term of terms()) {
    for (let i = folded.indexOf(term); i >= 0; i = folded.indexOf(term, i + term.length)) marks.fill(true, i, i + term.length)
  }
  const parts: { text: string; hit: boolean }[] = []
  for (let i = 0; i < text.length; ) {
    let j = i
    while (j < text.length && marks[j] === marks[i]) j++
    parts.push({ text: text.slice(i, j), hit: marks[i] })
    i = j
  }
  return parts
}

const crumbs = (path: string) => path.replace(/\.md$/, '').split('/').slice(0, -1).join(' / ')

let timer = 0
let request = 0
watch([query, mode], ([q, m]) => {
  clearTimeout(timer)
  if (q.trim().length < (m === 'title' ? 1 : 2)) {
    request++
    results.value = []
    total.value = 0
    state.value = 'idle'
    return
  }
  state.value = 'loading'
  timer = window.setTimeout(async () => {
    const id = ++request
    try {
      const data = await api.search(q, m)
      if (id !== request) return // une frappe plus récente a pris le relais
      results.value = data.results
      total.value = data.total
      active.value = 0
      state.value = 'done'
      list.value?.scrollTo({ top: 0 })
    } catch {
      if (id === request) state.value = 'error'
    }
  }, m === 'title' ? 60 : 120)
})

function toggleMode() {
  mode.value = mode.value === 'title' ? 'content' : 'title'
  input.value?.focus()
}

function move(delta: number) {
  if (!results.value.length) return
  active.value = (active.value + delta + results.value.length) % results.value.length
  nextTick(() => list.value?.querySelector('.result.active')?.scrollIntoView({ block: 'nearest' }))
}

function choose(result = results.value[active.value]) {
  if (result) emit('select', result.path, mode.value === 'content' ? (terms()[0] ?? '') : '')
}

onMounted(() => input.value?.focus())
</script>

<template>
  <div class="overlay top" @click.self="emit('close')">
    <div class="palette" role="dialog" aria-label="Recherche">
      <label class="palette-input">
        <Icon name="search" />
        <input
          ref="input"
          v-model="query"
          type="text"
          :placeholder="MODES[mode].placeholder"
          :aria-label="MODES[mode].placeholder"
          spellcheck="false"
          autocomplete="off"
          @keydown.down.prevent="move(1)"
          @keydown.up.prevent="move(-1)"
          @keydown.enter.prevent="choose()"
          @keydown.tab.prevent="toggleMode"
          @keydown.esc.prevent.stop="emit('close')"
        />
        <div class="segmented" role="group" aria-label="Type de recherche">
          <button
            v-for="(m, key) in MODES"
            :key="key"
            type="button"
            :class="{ on: mode === key }"
            @click="((mode = key), input?.focus())"
          >
            {{ m.label }}
          </button>
        </div>
      </label>

      <div v-if="results.length" ref="list" class="results">
        <button
          v-for="(r, i) in results"
          :key="r.path"
          class="result"
          :class="{ active: i === active }"
          @click="choose(r)"
          @mousemove="active = i"
        >
          <span class="result-head">
            <Icon name="file" />
            <span class="result-title ellipsis">
              <template v-for="(part, k) in highlight(r.title)" :key="k">
                <mark v-if="part.hit">{{ part.text }}</mark>
                <template v-else>{{ part.text }}</template>
              </template>
            </span>
            <span class="result-path ellipsis">{{ crumbs(r.path) }}</span>
          </span>
          <span v-for="(snippet, k) in r.snippets" :key="k" class="snippet">
            <template v-for="(part, n) in highlight(snippet)" :key="n">
              <mark v-if="part.hit">{{ part.text }}</mark>
              <template v-else>{{ part.text }}</template>
            </template>
          </span>
        </button>
      </div>
      <p v-else-if="state === 'done'" class="palette-empty">
        {{ mode === 'title' ? 'Aucune page ne porte ce nom' : 'Aucune page ne contient ce texte' }} : « {{ query.trim() }} ».
        <button type="button" class="linklike" @click="toggleMode">
          Chercher dans {{ mode === 'title' ? 'le contenu' : 'les noms de page' }}
        </button>
      </p>
      <p v-else-if="state === 'error'" class="palette-empty">La recherche a échoué. Réessayez.</p>
      <p v-else-if="state === 'idle'" class="palette-empty muted">
        <template v-if="mode === 'title'">Tapez le nom d'une page pour y aller directement.</template>
        <template v-else>
          Cherche dans le texte des pages publiées. Entourez de guillemets pour une "expression exacte".
        </template>
        <br />Les accents et la casse sont ignorés.
      </p>

      <footer class="palette-foot">
        <span><kbd>↑</kbd><kbd>↓</kbd> naviguer</span>
        <span><kbd>↵</kbd> ouvrir</span>
        <span><kbd>tab</kbd> {{ mode === 'title' ? 'chercher dans le contenu' : 'chercher un nom de page' }}</span>
        <span><kbd>esc</kbd> fermer</span>
        <span v-if="state === 'done' && total" class="count">
          {{ total }} page{{ total > 1 ? 's' : '' }}{{ total > results.length ? ` · ${results.length} affichées` : '' }}
        </span>
      </footer>
    </div>
  </div>
</template>
