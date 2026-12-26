export const GlobalWorkerOptions: { workerSrc: string }
export function getDocument(src: { data: Uint8Array }): {
  promise: Promise<{
    numPages: number
    getPage(pageNum: number): Promise<{
      getViewport(opts: { scale: number }): { width: number; height: number }
      render(opts: { canvasContext: CanvasRenderingContext2D | null; viewport: { width: number; height: number } }): { promise: Promise<void> }
    }>
    destroy(): Promise<void>
  }>
}
