import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'

import { browserSupabaseConfig, containsPrivilegedKey } from './src/services/supabase-config.ts'

const frontendRoot = fileURLToPath(new URL('.', import.meta.url))
const publicVariables = [
  'VITE_API_MODE', 'VITE_API_BASE_URL', 'VITE_MOCK_API_BASE_URL', 'VITE_MOCK_SCENARIO',
  'VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY',
  'VITE_POSE_WASM_URL', 'VITE_POSE_MODEL_URL', 'VITE_POSE_DELEGATE',
]
const providerSecrets = ['ADAPTION_API_KEY', 'ELEVENLABS_API_KEY']

export default defineConfig(({ command, mode }) => {
  const vars = loadEnv(mode, frontendRoot, ['VITE_', ...providerSecrets])
  // Vercel Marketplace supplies server variables and may use the legacy anon name.
  // Validate the public pair before adding anything to Vite's explicit allowlist.
  const runtimeUrl = process.env.SUPABASE_URL?.trim().replace(/\/$/, '')
  const publicKey = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY
  const browserKey = vars.VITE_SUPABASE_PUBLISHABLE_KEY || vars.VITE_SUPABASE_ANON_KEY
  if (command === 'build' && process.env.VERCEL === '1' && (runtimeUrl || publicKey || browserKey || vars.VITE_SUPABASE_URL)) {
    const server = browserSupabaseConfig('real', runtimeUrl, publicKey)
    const client = browserSupabaseConfig('real', vars.VITE_SUPABASE_URL || runtimeUrl, browserKey || publicKey)
    if (server.status !== 'ready' || client.status !== 'ready' || client.url !== server.url) {
      throw new Error('Frontier requires matching Supabase project URLs and valid public keys at build and runtime.')
    }
    vars.VITE_SUPABASE_URL = server.url
    vars.VITE_SUPABASE_PUBLISHABLE_KEY = server.publishableKey
  }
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
