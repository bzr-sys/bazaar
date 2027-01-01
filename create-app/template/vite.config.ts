import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { bazaar } from "@bzr/vite";

export default defineConfig({
  plugins: [
    vue(),
    // Installable app: manifest, icons from icon.svg, service worker, app ID
    bazaar({
      name: "Bazaar App",
      icon: "icon.svg",
      themeColor: "#1f6f5c",
      backgroundColor: "#f6f4ef",
    }),
  ],
  server: { port: Number(process.env.PORT ?? 8080), strictPort: true },
});
