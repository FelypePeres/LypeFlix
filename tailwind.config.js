/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        neutral: {
          800: '#0d0d10',
          900: '#050505',
          950: '#000000',
        },
        lype: {
          black: '#000000',
          deep: '#050505',
          obsidian: '#08080b',
          red: '#e50914',
        },
      },
    },
  },
  plugins: [],
}