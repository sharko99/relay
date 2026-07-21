import mdx from '@astrojs/mdx';
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';

// Update `site` to the real domain at deploy time (used for sitemap + canonical).
export default defineConfig({
  site: 'https://relay.sh',
  redirects: {
    '/docs': '/docs/getting-started/introduction',
  },
  integrations: [mdx(), react(), sitemap()],
  vite: {
    plugins: [tailwindcss()],
  },
  markdown: {
    // Syntax highlighting themed with our own CSS variables (defined per theme
    // in src/styles/globals.css), so code blocks track the light/dark toggle.
    shikiConfig: {
      theme: 'css-variables',
      wrap: false,
    },
  },
});
