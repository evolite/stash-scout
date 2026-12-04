import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default {
  content: [path.join(__dirname, "index.html"), path.join(__dirname, "src/**/*.ts")],
  theme: {
    extend: {
      // slashdir tokens (src/brand/slashdir.css). Tailwind mixes var() colours for /opacity modifiers.
      colors: {
        bg: "var(--sd-bg)",
        surface: "var(--sd-surface)",
        "surface-2": "var(--sd-raised)",
        "surface-3": "var(--sd-raised)",
        "surface-hover": "var(--sd-raised)",
        navbar: "var(--sd-bg)",
        secondary: "var(--sd-raised)",
        line: "var(--sd-line)",
        text: "var(--sd-text)",
        muted: "var(--sd-muted)",
        "text-faint": "var(--sd-muted)",
        accent: "var(--sd-accent)",
        "accent-dim": "color-mix(in srgb, var(--sd-accent) 16%, var(--sd-surface))",
        "on-accent": "var(--sd-on-accent)",
        link: "var(--sd-accent)",
        amber: "var(--sd-status-warn)",
        success: "var(--sd-status-ok)",
        warning: "var(--sd-status-warn)",
        danger: "var(--sd-status-down)",
      },
      borderRadius: {
        sm: "4px",
        DEFAULT: "var(--sd-radius-sm)",
        md: "var(--sd-radius-sm)",
        lg: "var(--sd-radius-md)",
      },
      boxShadow: {
        card: "0 1px 2px rgba(0,0,0,.35), 0 4px 14px rgba(0,0,0,.4)",
      },
      keyframes: {
        breathe: {
          "0%, 100%": { opacity: "0.5" },
          "50%": { opacity: "0.3" },
        },
      },
      animation: {
        breathe: "breathe 2s ease-in-out infinite",
      },
    },
  },
  plugins: [],
};
