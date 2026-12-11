import { NativeModule, requireOptionalNativeModule } from "expo"

export type ClipboardLinkHint = {
  changeCount: number
  hasLink: boolean
}

declare class ClipboardHintModule extends NativeModule {
  getLinkHint(): Promise<ClipboardLinkHint>
}

export default requireOptionalNativeModule<ClipboardHintModule>("ClipboardHintModule")
