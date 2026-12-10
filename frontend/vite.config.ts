import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  if (command === 'build' && loadEnv(mode, process.cwd()).VITE_API_MODE === 'mock') {
    throw new Error('SafeMove mock API mode is development-only.')
  }
  const apiTarget = 'http://127.0.0.1:8011'
  return {
    plugins: [react()],
    server: {
      proxy: {
        '/api/info': apiTarget,
        '/health': apiTarget,
      },
    },
  }
})
