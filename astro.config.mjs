import { defineConfig } from 'astro/config';

// A static site. The comments API runs as Cloudflare Pages Functions (the functions/ folder),
// which Cloudflare deploys next to the built site, so no Astro adapter is needed.
export default defineConfig({});
