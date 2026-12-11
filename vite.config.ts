import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

const backend = `http://localhost:${process.env.PORT ?? 4680}`

export default defineConfig({
  plugins: [vue()],
  server: {
    proxy: { '/api': backend, '/git': backend },
  },
})
