import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'

import { containsPrivilegedKey } from './src/services/supabase-config.ts'

const frontendRoot = fileURLToPath(new URL('.', import.meta.url))
const publicVariables = [
  'VITE_API_MODE', 'VITE_API_BASE_URL', 'VITE_MOCK_API_BASE_URL', 'VITE_MOCK_SCENARIO',
  'VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY',
]

export default defineConfig(({ command, mode }) => {
  const vars = loadEnv(mode, frontendRoot, 'VITE_')
  if (Object.entries(vars).some(([name, value]) =>
    value && (containsPrivilegedKey(value) || /^VITE_SUPABASE_(?:SECRET|SERVICE_ROLE)_KEY$/.test(name))
  )) {
    throw new Error('Backend-only Supabase credentials are forbidden in Vite environment variables.')
  }
  if (command === 'build' && vars.VITE_API_MODE === 'mock') {
    throw new Error('SafeMove mock API mode is development-only.')
  }
  const define = Object.fromEntries(publicVariables.map(
    name => ['import.meta.env.' + name, JSON.stringify(vars[name] ?? '')],
  ))
  const apiTarget = 'http://127.0.0.1:8011'
  return {
    plugins: [react()],
    envPrefix: [],
    define,
    server: { proxy: { '/api': apiTarget, '/health': apiTarget } },
  }
})
