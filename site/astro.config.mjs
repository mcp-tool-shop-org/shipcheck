// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import tailwindcss from '@tailwindcss/vite';

// https://astro.build/config
export default defineConfig({
  site: 'https://mcp-tool-shop-org.github.io',
  base: '/shipcheck',
  integrations: [
    starlight({
      title: 'Shipcheck',
      description: 'Shipcheck handbook — product standards and release gates for MCP Tool Shop',
      social: [
        { icon: 'github', label: 'GitHub', href: 'https://github.com/mcp-tool-shop-org/shipcheck' },
      ],
      components: {
        Search: './src/components/Search.astro',
      },
      sidebar: [
        { label: '← Shipcheck Home', link: '/' },
        {
          label: 'Handbook',
          items: [{ autogenerate: { directory: 'handbook' } }],
        },
      ],
      customCss: ['./src/styles/starlight-custom.css'],
      disable404Route: true,
    }),
  ],
  vite: {
    plugins: [tailwindcss()],
  },
});
