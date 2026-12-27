import { defineByokProvider } from '@tanstack/ai/byok'

/** For apps in which every user brings a Flatkey key of their own. */
export const flatkeyByok = defineByokProvider({
  id: 'flatkey',
  label: 'Flatkey',
  env: 'FLATKEY_API_KEY',
})
