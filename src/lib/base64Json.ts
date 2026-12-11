import { Buffer } from "buffer/"

export function decodeBase64Json<T>(param: string | null | undefined): T | null {
  if (!param) return null
  // URL decoding turns "+" into a space; put it back before reading the base64
  const base64 = param.replace(/ /g, "+")
  return JSON.parse(Buffer.from(base64, "base64").toString("utf8"))
}
