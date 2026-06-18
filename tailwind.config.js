/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        brand: {
          50: '#f0f7ff',
          100: '#e0effe',
          200: '#bae0fd',
          300: '#7cc8fc',
          400: '#38abf9',
          500: '#0e90eb',
          600: '#0273ca',
          700: '#035ca2',
          800: '#074e85',
          900: '#0c426e',
          950: '#082a4c',
        }
      }
    },
  },
  plugins: [],
  corePlugins: {
    preflight: false, // 禁用 preflight 避免与 Ant Design 的样式冲突
  }
}
