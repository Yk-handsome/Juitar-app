import '../style.css'
import * as pdfjsLib from '../pdfjs/pdf.min.mjs'
import { mountWorkspace, type PdfJsLike } from './workspace'

const assetUrl = (path: string): string => new URL(path, document.baseURI).href

;(pdfjsLib as unknown as { GlobalWorkerOptions: { workerSrc: string } }).GlobalWorkerOptions.workerSrc = new URL(
  '../pdfjs/pdf.worker.min.mjs',
  import.meta.url,
).href
window.pdfjsReady = Promise.resolve(pdfjsLib as unknown as PdfJsLike)
window.dispatchEvent(new Event('pdfjs-ready'))

const loadedScripts = new Map<string, Promise<void>>()

function loadClassicScript(relativePath: string): Promise<void> {
  const url = assetUrl(relativePath)
  const existing = loadedScripts.get(url)
  if (existing) return existing
  const promise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = url
    script.async = false
    script.onload = () => resolve()
    script.onerror = () => reject(new Error(`Failed to load ${relativePath}`))
    document.head.appendChild(script)
  })
  loadedScripts.set(url, promise)
  return promise
}

let externalLibsPromise: Promise<void> | null = null
function ensureExternalLibs(): Promise<void> {
  if (!externalLibsPromise) {
    const tasks: Promise<void>[] = []
    if (!window.alphaTab) tasks.push(loadClassicScript('alphatab/alphaTab.min.js'))
    if (!window.fflate) tasks.push(loadClassicScript('fflate/fflate.js'))
    externalLibsPromise = Promise.all(tasks).then(() => undefined)
  }
  return externalLibsPromise
}

const appRoot = document.querySelector<HTMLElement>('#app')
if (appRoot) {
  mountWorkspace({
    root: appRoot,
    ensureExternalLibs,
    getPdfJs: () => Promise.resolve(pdfjsLib as unknown as PdfJsLike),
    assetUrl,
  })
}
