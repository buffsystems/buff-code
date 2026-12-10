declare module "*.ttf" {
  const path: string
  export default path
}

declare module "pdfmake/build/pdfmake.js" {
  interface Pdf {
    getBuffer(): Promise<Uint8Array>
  }
  const pdfMake: {
    addVirtualFileSystem(files: Record<string, string>): void
    addFonts(fonts: Record<string, Record<"normal" | "bold" | "italics" | "bolditalics", string>>): void
    setUrlAccessPolicy(allow: (url: string) => boolean): void
    createPdf(document: unknown): Pdf
  }
  export default pdfMake
}
