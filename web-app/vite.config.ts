import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["favicon.svg", "apple-touch-icon.png"],
      devOptions: {
        enabled: true,
      },
      manifest: {
        id: "/",
        name: "MIZAN ERP — Enterprise Financial System",
        short_name: "MIZAN ERP",
        description:
          "Online-Only multi-entity double-entry ERP web workspace aligned with ADR-023.",
        theme_color: "#155E59",
        background_color: "#F8FAFC",
        display: "standalone",
        orientation: "any",
        start_url: "/",
        scope: "/",
        dir: "rtl",
        lang: "ar",
        icons: [
          {
            src: "pwa-192x192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "pwa-maskable-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        // Strict Online-Only policy (ADR-023):
        // Cache ONLY static UI shell assets. NEVER cache /api/* financial responses.
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            urlPattern: /^\/api\/.*$/i,
            handler: "NetworkOnly",
          },
        ],
      },
    }),
  ],
  server: {
    port: 3000,
    host: "0.0.0.0",
    allowedHosts: [".run.app", "localhost", "127.0.0.1"],
  },
  preview: {
    port: 3000,
    host: "0.0.0.0",
    allowedHosts: [".run.app", "localhost", "127.0.0.1"],
  },
});
