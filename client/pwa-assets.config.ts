import {
  defineConfig,
  createAppleSplashScreens,
} from '@vite-pwa/assets-generator/config'

export default defineConfig({
  headLinkOptions: {
    preset: '2023',
  },
  preset: {
    transparent: {
      sizes: [64, 192, 512],
      favicons: [[48, 'favicon.ico']],
      padding: 0,
    },
    maskable: {
      sizes: [512],
      padding: 0,
      resizeOptions: {
        background: '#222219',
      },
    },
    apple: {
      sizes: [180],
      padding: 0,
      resizeOptions: {
        background: '#222219',
      },
    },
  },
  images: ['public/pwa-icon-maskable-source.svg'],
})
