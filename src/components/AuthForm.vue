<script setup lang="ts">
import { reactive, ref } from 'vue'
import { api, type User } from '../api'

const props = defineProps<{ setup: boolean }>()
const emit = defineEmits<{ done: [user: User] }>()

const form = reactive({ username: '', name: '', email: '', password: '' })
const error = ref('')
const busy = ref(false)

async function submit() {
  busy.value = true
  error.value = ''
  try {
    const { user } = props.setup ? await api.setup(form) : await api.login(form)
    emit('done', user)
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="auth">
    <form class="card" @submit.prevent="submit">
      <h1>Weld</h1>
      <p class="muted">
        {{ setup ? 'Premier lancement : créez le compte administrateur.' : 'Connectez-vous pour accéder à la documentation.' }}
      </p>
      <label>Nom d'utilisateur<input v-model="form.username" autocomplete="username" required autofocus /></label>
      <template v-if="setup">
        <label>Nom affiché dans les commits<input v-model="form.name" autocomplete="name" /></label>
        <label>E-mail<input v-model="form.email" type="email" autocomplete="email" /></label>
      </template>
      <label>
        Mot de passe
        <input v-model="form.password" type="password" :autocomplete="setup ? 'new-password' : 'current-password'" required />
      </label>
      <p v-if="error" class="error">{{ error }}</p>
      <button class="primary" :disabled="busy">{{ setup ? 'Créer le compte' : 'Se connecter' }}</button>
    </form>
  </main>
</template>
