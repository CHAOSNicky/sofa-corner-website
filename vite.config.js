import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    // thousands of frame files: no need to watch them
    watch: { ignored: ['**/public/frames/**', '**/public/video/**'] },
  },
});
