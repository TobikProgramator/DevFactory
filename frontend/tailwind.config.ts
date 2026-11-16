import type { Config } from "tailwindcss";

const v = (name: string) => `rgb(var(--${name}) / <alpha-value>)`;

export default {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // neutrals: midnight navy ground, blue-grey surfaces
        canvas: v("base"), surface: v("surface"), raised: v("raised"), line: v("line"), strong: v("strong"),
        ink: v("ink"), muted: v("muted"), faint: v("faint"),
        // accents (also the ten role hues)
        violet: v("violet"), coral: v("coral"), cyan: v("cyan"), mint: v("mint"), amber: v("amber"),
        rose: v("rose"), blue: v("blue"), orange: v("orange"), pink: v("pink"), indigo: v("indigo"),
        accent: v("accent"),
      },
      fontFamily: {
        sans: ["var(--font-sans)", "system-ui", "sans-serif"],
        display: ["var(--font-display)", "var(--font-sans)", "system-ui", "sans-serif"],
        mono: ["var(--font-mono)", "ui-monospace", "monospace"],
      },
      fontSize: {
        "2xs": ["11px", "16px"], xs: ["12px", "18px"], sm: ["13px", "20px"], base: ["14px", "22px"],
        lg: ["16px", "24px"], xl: ["20px", "28px"], "2xl": ["24px", "30px"], "3xl": ["30px", "36px"],
      },
      borderRadius: { sm: "4px", DEFAULT: "6px", md: "8px", lg: "10px", xl: "14px" },
      transitionTimingFunction: { out: "cubic-bezier(0.16, 1, 0.3, 1)" },
    },
  },
  plugins: [],
} satisfies Config;
