/** Tailwind preset mapping utility classes to the CSS variable design tokens (see src/tokens.css). */
module.exports = {
  darkMode: ["class", '[data-theme="dark"]'],
  theme: {
    extend: {
      colors: {
        bg: "var(--wol-bg)",
        surface: "var(--wol-surface)",
        "surface-2": "var(--wol-surface-2)",
        text: "var(--wol-text)",
        muted: "var(--wol-text-muted)",
        border: "var(--wol-border)",
        "border-strong": "var(--wol-border-strong)",
        primary: "var(--wol-primary)",
        "on-primary": "var(--wol-on-primary)",
        accent: "var(--wol-accent)",
        "on-accent": "var(--wol-on-accent)",
        "accent-text": "var(--wol-accent-text)",
        success: "var(--wol-success)",
        warning: "var(--wol-warning)",
        danger: "var(--wol-danger)",
        info: "var(--wol-info)",
        "success-bg": "var(--wol-success-bg)",
        "warning-bg": "var(--wol-warning-bg)",
        "danger-bg": "var(--wol-danger-bg)",
        "info-bg": "var(--wol-info-bg)",
      },
      fontFamily: {
        sans: ["var(--wol-font-sans)"],
        mono: ["var(--wol-font-mono)"],
      },
      borderRadius: {
        sm: "var(--wol-radius-sm)",
        md: "var(--wol-radius-md)",
        lg: "var(--wol-radius-lg)",
      },
      boxShadow: {
        1: "var(--wol-shadow-1)",
        2: "var(--wol-shadow-2)",
        focus: "var(--wol-focus-ring)",
      },
      minHeight: { target: "var(--wol-target-min)", primary: "var(--wol-target-primary)" },
      minWidth: { target: "var(--wol-target-min)" },
      transitionDuration: { fast: "var(--wol-dur-fast)", base: "var(--wol-dur-base)" },
      fontSize: {
        // 1.200 minor-third scale, rem based so OS/browser text scaling works
        xs: ["0.8125rem", { lineHeight: "1.15rem" }],
        sm: ["0.9375rem", { lineHeight: "1.4rem" }],
        base: ["1rem", { lineHeight: "1.55rem" }],
        lg: ["1.2rem", { lineHeight: "1.75rem" }],
        xl: ["1.44rem", { lineHeight: "2rem" }],
        "2xl": ["1.728rem", { lineHeight: "2.25rem" }],
        "3xl": ["2.074rem", { lineHeight: "2.6rem" }],
      },
    },
  },
};
