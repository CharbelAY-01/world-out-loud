/** @type {import('tailwindcss').Config} */
module.exports = {
  presets: [require("../../packages/ui/tailwind-preset.cjs")],
  content: ["./index.html", "./src/**/*.{ts,tsx}", "../../packages/ui/src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      // phones in landscape: little vertical room, so the header/nav chrome is compacted
      screens: { short: { raw: "(orientation: landscape) and (max-height: 500px)" } },
    },
  },
};
