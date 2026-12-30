import { existsSync } from 'node:fs'

// 可显式选择已有的浏览器。原工作站找不到本地路径时，沿用 Playwright 自己的配置。
const workstation = 'D:/playwright-browsers/chromium-1228/chrome-win64/chrome.exe'
export const localChromium = process.env.CHROMIUM_PATH || (existsSync(workstation) ? workstation : undefined)
