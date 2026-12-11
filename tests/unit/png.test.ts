import { deflateSync } from "zlib"
import { decodePng, padAndEnlarge } from "@/lib/png"

describe("png", () => {
  it("decodes every row filter", () => {
    const width = 5
    const height = 5
    const rows: number[] = []
    for (let y = 0; y < height; y++) {
      rows.push(y)
      for (let x = 0; x < width * 3; x++) rows.push((x * 17 + y * 31) % 256)
    }
    const chunk = (type: string, body: Uint8Array) => {
      const head = Buffer.alloc(8)
      head.writeUInt32BE(body.length)
      head.write(type, 4, "ascii")
      return Buffer.concat([head, Buffer.from(body), Buffer.alloc(4)])
    }
    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(width, 0)
    ihdr.writeUInt32BE(height, 4)
    ihdr.set([8, 2, 0, 0, 0], 8)
    const png = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", ihdr),
      chunk("IDAT", deflateSync(Buffer.from(rows))),
      chunk("IEND", new Uint8Array()),
    ])
    const image = decodePng(png)
    expect([image.width, image.height]).toEqual([width, height])
    expect(Array.from(image.data.subarray(0, 4))).toEqual([0, 17, 34, 255])
  })

  it("frames the image in white and enlarges it", () => {
    const image = { width: 60, height: 60, data: new Uint8Array(60 * 60 * 4).fill(0) }
    for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255
    const framed = padAndEnlarge(image, 0.5, 480)
    expect([framed.width, framed.height]).toEqual([480, 480])
    const pixel = (x: number, y: number) =>
      Array.from(framed.data.subarray((y * 480 + x) * 4, (y * 480 + x) * 4 + 4))
    expect(pixel(10, 10)).toEqual([255, 255, 255, 255])
    expect(pixel(240, 240)).toEqual([0, 0, 0, 255])
    expect(pixel(110, 240)).toEqual([255, 255, 255, 255])
    expect(pixel(130, 240)).toEqual([0, 0, 0, 255])
    expect(pixel(370, 240)).toEqual([255, 255, 255, 255])
    expect(pixel(355, 240)).toEqual([0, 0, 0, 255])
  })
})
