import type { ContentBlock } from '@agentclientprotocol/sdk'

export type PiImage = {
  type: 'image'
  mimeType: string
  data: string
}

export function promptToSessionTitle(blocks: ContentBlock[]): string | null {
  const normalized = blocks
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map(block => block.text)
    .join(' ')
    .replace(/\s+/gu, ' ')
    .trim()

  if (!normalized) return null
  return Array.from(normalized).slice(0, 80).join('')
}

export function promptToPiMessage(blocks: ContentBlock[]): {
  message: string
  images: PiImage[]
} {
  let message = ''
  let previousAppendedText = false
  const images: PiImage[] = []

  for (const b of blocks) {
    switch (b.type) {
      case 'text':
        if (b.text.length === 0) break
        // The markers below are line-oriented and prefix their own newline, so
        // text arriving after one would run into it (`[Context] file:///x` +
        // `describe this`). Close that open line first; consecutive text blocks
        // still concatenate verbatim.
        if (!previousAppendedText && message.length > 0 && !message.endsWith('\n')) message += '\n'
        message += b.text
        previousAppendedText = true
        break

      case 'resource_link':
        // A lightweight, human-readable hint for the LLM.
        message += `\n[Context] ${b.uri}`
        previousAppendedText = false
        break

      case 'image': {
        // pi expects base64 image bytes in `data` without a data-url prefix.
        images.push({
          type: 'image',
          mimeType: b.mimeType,
          data: b.data
        })
        break
      }

      case 'resource': {
        // Clients should not send this if embeddedContext=false, but be resilient.
        const r: any = (b as any).resource
        const uri = typeof r?.uri === 'string' ? r.uri : '(unknown)'

        if (typeof r?.text === 'string') {
          // TextResourceContents
          const mime = typeof r?.mimeType === 'string' ? r.mimeType : 'text/plain'
          message += `\n[Embedded Context] ${uri} (${mime})\n${r.text}`
        } else if (typeof r?.blob === 'string') {
          // BlobResourceContents
          const mime = typeof r?.mimeType === 'string' ? r.mimeType : 'application/octet-stream'
          const bytes = Buffer.byteLength(r.blob, 'base64')
          message += `\n[Embedded Context] ${uri} (${mime}, ${bytes} bytes)`
        } else {
          message += `\n[Embedded Context] ${uri}`
        }
        previousAppendedText = false
        break
      }

      case 'audio': {
        // Not supported by pi. Provide a marker so we don't silently drop context.
        const bytes = Buffer.byteLength(b.data, 'base64')
        message += `\n[Audio] (${b.mimeType}, ${bytes} bytes) not supported by pi-acp`
        previousAppendedText = false
        break
      }

      default:
        // Ignore unknown block types for now.
        break
    }
  }

  return { message, images }
}
