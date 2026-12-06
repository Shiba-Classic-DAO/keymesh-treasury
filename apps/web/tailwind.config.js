/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        mono: ['JetBrains Mono', 'ui-monospace', 'monospace'],
        serif: ['Instrument Serif', 'ui-serif', 'serif'],
        sans: ['Inter Tight', 'ui-sans-serif', 'system-ui'],
      },
      colors: {
        ink: {
          950: '#08080a',
          900: '#0d0d10',
          800: '#15151a',
          700: '#1f1f26',
          600: '#2a2a33',
          500: '#3a3a45',
          400: '#5e5e6b',
          300: '#8a8a94',
          200: '#b8b8be',
          100: '#e8e8eb',
        },
        accent: {
          lime: '#c8f25c',
          amber: '#f5a524',
          rust: '#e2483e',
          cyan: '#7ce0e0',
          violet: '#a78bfa',
        },
      },
    },
  },
  plugins: [],
};
