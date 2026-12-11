<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import Icon from './Icon.vue'

export interface Node {
  name: string
  path?: string // page ; absent pour un simple dossier
  title?: string // titre de la page publiée ; à défaut on affiche le nom du fichier
  dir: string // chemin du dossier ; '' pour une page sans sous-pages
  draft?: string
  children: Node[]
}

/** `fold` : dernière commande « tout replier / tout déplier » donnée depuis la barre latérale. */
const props = defineProps<{ node: Node; current: string; depth: number; fold: { open: boolean } }>()
const open = ref(props.fold.open)
watch(
  () => props.fold,
  (fold) => (open.value = fold.open),
)

// Le dossier qui contient la page ouverte se déplie tout seul.
watch(
  () => props.current,
  (current) => {
    if (props.node.dir && current.startsWith(`${props.node.dir}/`)) open.value = true
  },
  { immediate: true },
)

// La page ouverte (depuis la recherche, un lien, le fil d'Ariane…) est amenée à l'écran dans la liste.
const row = ref<HTMLElement>()
watch(
  () => props.node.path === props.current,
  (active) => {
    if (!active) return
    // Deux passes : les dossiers parents doivent d'abord finir de se déplier.
    nextTick(() =>
      nextTick(() => {
        const el = row.value
        const pane = el?.closest('nav')
        if (!el || !pane) return
        const a = el.getBoundingClientRect()
        const b = pane.getBoundingClientRect()
        if (a.top < b.top || a.bottom > b.bottom) el.scrollIntoView({ block: 'center' })
      }),
    )
  },
  { immediate: true },
)
</script>

<template>
  <li>
    <div
      ref="row"
      class="tree-item"
      :class="{ active: node.path === current, folder: node.children.length > 0 }"
      :style="{ paddingLeft: `${8 + depth * 14}px` }"
    >
      <button
        v-if="node.children.length"
        class="twisty"
        :aria-label="open ? 'Replier' : 'Déplier'"
        :aria-expanded="open"
        @click="open = !open"
      >
        <Icon name="chevron" class="chevron" :class="{ open }" />
      </button>
      <Icon v-else name="file" />
      <a v-if="node.path" :href="`#/${node.path}`" :title="node.path" class="tree-link ellipsis">{{ node.title ?? node.name.replace(/\.md$/, '') }}</a>
      <button v-else class="tree-link ellipsis" @click="open = !open">{{ node.name }}</button>
      <span v-if="node.draft" class="dot" title="Brouillon non publié"></span>
    </div>
    <ul v-if="node.children.length" v-show="open">
      <TreeNode v-for="child in node.children" :key="child.name" :node="child" :current="current" :depth="depth + 1" :fold="fold" />
    </ul>
  </li>
</template>
