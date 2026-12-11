export type ClipboardRequestOffer = {
  offered: boolean
  isOpening: boolean
  onCopiedText: (text: string) => boolean
  onDismiss: () => void
}
