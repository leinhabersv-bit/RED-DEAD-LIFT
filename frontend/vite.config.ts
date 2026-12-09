import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  if (command === 'build' && loadEnv(mode, process.cwd()).VITE_API_MODE === 'mock') {
    throw new Error('SafeMove mock API mode is development-only.')
  }
  return { plugins: [react()] }
})
