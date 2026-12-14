<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon, { type IconName } from './Icon.vue'

defineProps<{ name: string }>()
const emit = defineEmits<{ close: [] }>()

interface Step {
  /** Valeur de l'attribut `data-tour` des éléments à mettre en avant. */
  target: string
  title: string
  text: string
  keys?: string[]
}

const POINTS: { icon: IconName; title: string; text: string }[] = [
  { icon: 'edit', title: 'Écrivez comme vous voulez', text: 'Éditeur visuel ou Markdown brut, la page reste un simple fichier .md.' },
  { icon: 'history', title: 'Publiez sans crainte', text: 'Chaque publication est un commit : tout l’historique reste consultable et restaurable.' },
  { icon: 'code', title: 'Gardez la main', text: 'La documentation vit dans un dépôt Git que vous pouvez cloner, modifier et pousser.' },
]

const STEPS: Step[] = [
  {
    target: 'tree',
    title: 'Vos pages',
    text: 'L’arborescence reflète les dossiers du dépôt. Une page « guide.md » placée à côté d’un dossier « guide/ » en devient la page parente.',
  },
  {
    target: 'create',
    title: 'Créer ou importer',
    text: 'Créez une page en donnant son chemin (les dossiers sont créés automatiquement), ou importez des fichiers Markdown existants.',
  },
  {
    target: 'search',
    title: 'Tout retrouver',
    text: 'Allez à une page par son nom, ou cherchez dans le texte de toutes les pages publiées.',
    keys: ['⌘K', '⌘⇧F'],
  },
  {
    target: 'modes',
    title: 'Visuel ou Markdown',
    text: 'Basculez à tout moment entre l’éditeur visuel et la source Markdown : c’est le même contenu.',
  },
  {
    target: 'publish',
    title: 'Brouillon, puis publication',
    text: 'Un brouillon n’est visible que de vous. Publier crée un commit dans le dépôt et rend la page visible de tous.',
    keys: ['⌘S'],
  },
  {
    target: 'more',
    title: 'Historique et réglages',
    text: 'Retrouvez ici les versions précédentes de la page, le renommage, la suppression et la largeur d’affichage.',
  },
  {
    target: 'clone',
    title: 'Travailler en local',
    text: 'Clonez le dépôt pour écrire dans votre éditeur habituel : ce que vous poussez apparaît ici, et inversement.',
  },
]

const GAP = 12
const PAD = 6

/** -1 : modale d'accueil ; sinon index dans `steps`. */
const index = ref(-1)
const steps = ref<Step[]>([])
const hole = ref({ top: 0, left: 0, width: 0, height: 0 })
const tip = ref<{ top: number; left: number } | null>(null)
const popover = ref<HTMLElement>()
const primary = ref<HTMLButtonElement>()

const step = computed(() => steps.value[index.value])
const last = computed(() => index.value === steps.value.length - 1)

const targets = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(`[data-tour="${name}"]`)].filter((el) => el.getClientRects().length)

function begin() {
  // Les étapes dont la cible est absente (aucune page ouverte, par exemple) sont sautées.
  steps.value = STEPS.filter((s) => targets(s.target).length)
  if (steps.value.length) index.value = 0
  else emit('close')
}

function next() {
  if (index.value < 0) begin()
  else if (last.value) emit('close')
  else index.value++
}

function previous() {
  if (index.value >= 0) index.value--
}

async function place(scroll = false) {
  if (!step.value) return
  const els = targets(step.value.target)
  if (!els.length) return
  if (scroll) els[0].scrollIntoView({ block: 'nearest' })
  await nextTick()
  const rects = els.map((el) => el.getBoundingClientRect())
  const vw = window.innerWidth
  const vh = window.innerHeight
  // Le cadre reste entièrement visible, même autour d'une cible collée au bord de la fenêtre.
  const top = Math.max(4, Math.min(...rects.map((r) => r.top)) - PAD)
  const left = Math.max(4, Math.min(...rects.map((r) => r.left)) - PAD)
  const right = Math.min(vw - 4, Math.max(...rects.map((r) => r.right)) + PAD)
  const bottom = Math.min(vh - 4, Math.max(...rects.map((r) => r.bottom)) + PAD)
  hole.value = { top, left, width: right - left, height: bottom - top }

  const w = popover.value?.offsetWidth ?? 0
  const h = popover.value?.offsetHeight ?? 0
  // À droite de la cible si la place le permet, sinon dessous, dessus, à gauche.
  let pos: { top: number; left: number }
  if (right + GAP + w <= vw - GAP) pos = { top, left: right + GAP }
  else if (bottom + GAP + h <= vh - GAP) pos = { top: bottom + GAP, left }
  else if (top - GAP - h >= GAP) pos = { top: top - GAP - h, left }
  else if (left - GAP - w >= GAP) pos = { top, left: left - GAP - w }
  else pos = { top: vh - h - GAP, left: (vw - w) / 2 }
  tip.value = {
    top: Math.max(GAP, Math.min(pos.top, vh - h - GAP)),
    left: Math.max(GAP, Math.min(pos.left, vw - w - GAP)),
  }
}

watch(
  index,
  async () => {
    await place(true)
    primary.value?.focus()
  },
  { flush: 'post' },
)

const reflow = () => place()

function onKey(e: KeyboardEvent) {
  // Le tutoriel a la main : les raccourcis de l'application attendent sa fermeture.
  e.stopPropagation()
  if (e.key === 'Escape') emit('close')
  else if (e.key === 'ArrowRight') next()
  else if (e.key === 'ArrowLeft') previous()
  else if (e.key === 'Tab') {
    // Le focus reste dans le tutoriel.
    const buttons = [...(popover.value?.querySelectorAll('button') ?? [])]
    if (!buttons.length) return
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement)
    e.preventDefault()
    buttons[(i + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length].focus()
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('resize', reflow)
  window.addEventListener('scroll', reflow, true)
  primary.value?.focus()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey, true)
  window.removeEventListener('resize', reflow)
  window.removeEventListener('scroll', reflow, true)
})
</script>

<template>
  <div v-if="index < 0" class="overlay tour-layer">
    <div ref="popover" class="card welcome" role="dialog" aria-modal="true" aria-labelledby="welcome-title">
      <span class="mark big"></span>
      <h2 id="welcome-title">Bienvenue dans Weld{{ name ? `, ${name.split(/\s+/)[0]}` : '' }}</h2>
      <p class="muted">Une documentation en Markdown, adossée à un dépôt Git.</p>
      <ul class="welcome-points">
        <li v-for="p in POINTS" :key="p.title">
          <span class="welcome-icon"><Icon :name="p.icon" /></span>
          <span>
            <strong>{{ p.title }}</strong>
            <span class="muted">{{ p.text }}</span>
          </span>
        </li>
      </ul>
      <div class="actions">
        <button type="button" @click="emit('close')">Passer</button>
        <button ref="primary" type="button" class="primary" @click="next">Faire le tour · 1 min</button>
      </div>
    </div>
  </div>

  <div v-else class="tour tour-layer">
    <div class="tour-hole" :style="{ top: `${hole.top}px`, left: `${hole.left}px`, width: `${hole.width}px`, height: `${hole.height}px` }"></div>
    <div
      ref="popover"
      class="card tour-tip"
      :class="{ placed: tip }"
      :style="tip ? { top: `${tip.top}px`, left: `${tip.left}px` } : undefined"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tour-title"
    >
      <small class="muted">{{ index + 1 }} / {{ steps.length }}</small>
      <h2 id="tour-title">{{ step.title }}</h2>
      <p aria-live="polite">{{ step.text }}</p>
      <p v-if="step.keys" class="tour-keys"><kbd v-for="k in step.keys" :key="k">{{ k }}</kbd></p>
      <div class="actions">
        <button type="button" class="tour-skip" @click="emit('close')">Passer</button>
        <button v-if="index > 0" type="button" @click="previous">Précédent</button>
        <button ref="primary" type="button" class="primary" @click="next">{{ last ? 'Terminer' : 'Suivant' }}</button>
      </div>
    </div>
  </div>
</template>
