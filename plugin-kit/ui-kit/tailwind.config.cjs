// The kit's Tailwind settings for screens built with `acb-kit build-ui`. The tokens' own bridge
// (shared/design-tokens/tailwind-bridge.app.cjs) is the preset; this adds shadcn's names mapped onto the tokens
// (the one mapping table) and the token spaces. No colour or size is written out here: every value is a token.
const rgb = name => `rgb(var(--color-${name}-rgb) / <alpha-value>)`
const space = Object.fromEntries(['1', '1-5', '2', '2-5', '3', '4', '5', '6', '7', '8'].map(k => [k.replace('-', '.'), `var(--space-${k})`]))
module.exports = {
  corePlugins: { preflight: false },
  theme: {
    spacing: { 0: '0px', ...space, px: '1px' },
    // Only the tokens' colours (the preset adds them) and shadcn's names for them: Tailwind's own palette (red-500…) is gone.
    colors: { transparent: 'transparent', current: 'currentColor', inherit: 'inherit' },
    extend: {
      colors: {
        background: rgb('bg'), foreground: rgb('text'), card: rgb('surface'), 'card-foreground': rgb('text'),
        muted: rgb('surface-sunken'), 'muted-foreground': rgb('text-muted'), border: rgb('border'), input: rgb('border-control'),
        ring: rgb('focus-ring'), 'primary-foreground': rgb('on-primary'), destructive: rgb('danger'), 'destructive-foreground': rgb('on-danger'),
        accent: rgb('selected-bg'), 'accent-foreground': rgb('selected-text'), surface: rgb('surface'),
      },
      borderRadius: { lg: 'var(--radius-card)', md: 'var(--radius-control)', sm: 'var(--radius-small)', pill: 'var(--radius-pill)' },
      maxHeight: { post: '70vh' },
      // One width for the labels of label-and-value lines (the app's own `w-24`), so they stand in one column.
      width: { 24: '6rem' },
    },
  },
}
