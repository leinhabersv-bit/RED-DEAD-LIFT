import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'

import { containsPrivilegedKey } from './src/services/supabase-config.ts'

const frontendRoot = fileURLToPath(new URL('.', import.meta.url))
const publicVariables = [
  'VITE_API_MODE', 'VITE_API_BASE_URL', 'VITE_MOCK_API_BASE_URL', 'VITE_MOCK_SCENARIO',
  'VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY',
  'VITE_POSE_WASM_URL', 'VITE_POSE_MODEL_URL', 'VITE_POSE_DELEGATE',
]
const providerSecrets = ['ADAPTION_API_KEY', 'ELEVENLABS_API_KEY']

export default defineConfig(({ command, mode }) => {
  const vars = loadEnv(mode, frontendRoot, ['VITE_', ...providerSecrets])
  const configuredSecrets = providerSecrets.map(name => vars[name]).filter(Boolean)
  if (Object.entries(vars).some(([name, value]) => name.startsWith('VITE_') && value && (
    /^VITE_(?:ADAPTION|ELEVENLABS)_/.test(name) ||
    /pt_live_[A-Za-z0-9_-]{8,}/.test(value) ||
    configuredSecrets.some(secret => value.includes(secret))
  ))) {
    throw new Error('Backend-only AI provider credentials are forbidden in Vite environment variables.')
  }
  if (Object.entries(vars).some(([name, value]) =>
    name.startsWith('VITE_') && value &&
    (containsPrivilegedKey(value) || /^VITE_SUPABASE_(?:SECRET|SERVICE_ROLE)_KEY$/.test(name))
  )) {
    throw new Error('Backend-only Supabase credentials are forbidden in Vite environment variables.')
  }
  if (command === 'build' && vars.VITE_API_MODE === 'mock') {
    throw new Error('SafeMove mock API mode is development-only.')
  }
  const define = Object.fromEntries(publicVariables.map(
    name => ['import.meta.env.' + name, JSON.stringify(vars[name] ?? '')],
  ))
  const apiTarget = process.env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:8010'
  return {
    plugins: [react()],
    envPrefix: [],
    define,
    server: { proxy: { '/api': apiTarget, '/health': apiTarget } },
  }
})
