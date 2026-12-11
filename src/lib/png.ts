import { unzlibSync, zlibSync } from "fflate"

export type RgbaImage = { width: number; height: number; data: Uint8Array }

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const b of bytes) crc = CRC_TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

const readU32 = (b: Uint8Array, o: number) =>
  ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0

function paeth(a: number, b: number, c: number) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

/** Only 8-bit, non-interlaced RGB or RGBA */
export function decodePng(png: Uint8Array): RgbaImage {
  if (!SIGNATURE.every((b, i) => png[i] === b)) throw new Error("Not a PNG")
  let width = 0
  let height = 0
  let colourType = 0
  const idat: Uint8Array[] = []
  for (let o = 8; o < png.length; ) {
    const length = readU32(png, o)
    const type = String.fromCharCode(...png.subarray(o + 4, o + 8))
    const body = png.subarray(o + 8, o + 8 + length)
    if (type === "IHDR") {
      width = readU32(body, 0)
      height = readU32(body, 4)
      colourType = body[9]
      if (body[8] !== 8 || body[12] !== 0 || (colourType !== 2 && colourType !== 6)) {
        throw new Error("Unsupported PNG")
      }
    } else if (type === "IDAT") {
      idat.push(body)
    } else if (type === "IEND") {
      break
    }
    o += 12 + length
  }
  const compressed = new Uint8Array(idat.reduce((n, c) => n + c.length, 0))
  idat.reduce((o, c) => (compressed.set(c, o), o + c.length), 0)
  const raw = unzlibSync(compressed)
  const channels = colourType === 6 ? 4 : 3
  const stride = width * channels
  const pixels = new Uint8Array(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? pixels[y * stride + x - channels] : 0
      const b = y > 0 ? pixels[(y - 1) * stride + x] : 0
      const c = x >= channels && y > 0 ? pixels[(y - 1) * stride + x - channels] : 0
      const predictor = [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter]
      if (predictor === undefined) throw new Error("Bad PNG filter")
      pixels[y * stride + x] = (line[x] + predictor) & 0xff
    }
  }
  if (channels === 4) return { width, height, data: pixels }
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    data.set(pixels.subarray(i * 3, i * 3 + 3), i * 4)
    data[i * 4 + 3] = 255
  }
  return { width, height, data }
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, body.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(body, 8)
  view.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)))
  return out
}

export function encodePng({ width, height, data }: RgbaImage): Uint8Array {
  const ihdr = new Uint8Array(13)
  const view = new DataView(ihdr.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  ihdr.set([8, 6, 0, 0, 0], 8)
  const raw = new Uint8Array((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) {
    raw.set(data.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1)
  }
  const parts = [
    Uint8Array.from(SIGNATURE),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlibSync(raw)),
    chunk("IEND", new Uint8Array()),
  ]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  parts.reduce((o, p) => (out.set(p, o), o + p.length), 0)
  return out
}

export function padAndEnlarge(image: RgbaImage, margin: number, size: number): RgbaImage {
  const side = Math.max(image.width, image.height) * (1 + 2 * margin)
  const offsetX = (side - image.width) / 2
  const offsetY = (side - image.height) / 2
  const sample = (x: number, y: number, ch: number) => {
    const sx = Math.round(x - offsetX)
    const sy = Math.round(y - offsetY)
    if (sx < 0 || sy < 0 || sx >= image.width || sy >= image.height) return 255
    const value = image.data[(sy * image.width + sx) * 4 + ch]
    if (ch === 3) return 255
    const alpha = image.data[(sy * image.width + sx) * 4 + 3] / 255
    return value * alpha + 255 * (1 - alpha)
  }
  const data = new Uint8Array(size * size * 4)
  const scale = side / size
  for (let y = 0; y < size; y++) {
    const fy = (y + 0.5) * scale - 0.5
    const y0 = Math.floor(fy)
    const wy = fy - y0
    for (let x = 0; x < size; x++) {
      const fx = (x + 0.5) * scale - 0.5
      const x0 = Math.floor(fx)
      const wx = fx - x0
      for (let ch = 0; ch < 4; ch++) {
        const top = sample(x0, y0, ch) * (1 - wx) + sample(x0 + 1, y0, ch) * wx
        const bottom = sample(x0, y0 + 1, ch) * (1 - wx) + sample(x0 + 1, y0 + 1, ch) * wx
        data[(y * size + x) * 4 + ch] = Math.round(top * (1 - wy) + bottom * wy)
      }
    }
  }
  return { width: size, height: size, data }
}
