import type { Config } from "tailwindcss";

const v = (name: string) => `rgb(var(--${name}) / <alpha-value>)`;

export default {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        canvas: v("base"), surface: v("surface"), raised: v("raised"), line: v("line"), strong: v("strong"),
        ink: v("ink"), muted: v("muted"), faint: v("faint"),
        amber: v("amber"), teal: v("teal"), coral: v("coral"), violet: v("violet"), sky: v("sky"),
      },
      fontFamily: {
        sans: ["var(--font-sans)", "system-ui", "sans-serif"],
        mono: ["var(--font-mono)", "ui-monospace", "monospace"],
      },
      fontSize: {
        "2xs": ["11px", "16px"], xs: ["12px", "18px"], sm: ["13px", "20px"], base: ["14px", "22px"],
        lg: ["16px", "24px"], xl: ["20px", "28px"], "2xl": ["26px", "32px"],
      },
      borderRadius: { sm: "3px", DEFAULT: "5px", md: "6px", lg: "8px" },
    },
  },
  plugins: [],
} satisfies Config;
