// Draws the guides shown on the camera screen into assets/images/ScanGuide.
// - overlay-*: laid over the whole camera frame. The surround is dimmed like the SDK's own mask,
//   with a cut-out in the document's shape, gold corners around it, a faint drawing of the side
//   to show inside it and, for a card, the thumb holding it by its edge.
// - flip-card-*: the card alone, for the SDK's turn-over animation.
// - tilt: the icon shown under the frame while the tilt checks run.
// - blank: replaces the SDK's own tilt animation, which sits over the document.
// The overlay's proportions are the camera frame's on an iPhone (0.598); the SDK fills the frame
// with it, so the cut-out stays centred on other screens. CUTOUT_* tell the app where it lands.
// Usage: npm i --no-save @resvg/resvg-js && node scripts/scan-guides.mjs
import { Resvg } from "@resvg/resvg-js"
import { writeFileSync } from "fs"

const OUT = "assets/images/ScanGuide"
const W = 1206
const H = 2016
const CUTOUT_WIDTH = 0.84
const CUTOUT_CENTRE_Y = 0.55
const MASK = "rgba(20,34,98,0.75)"
const GOLD = "#F6D38F"
const faint = (a) => `rgba(255,255,255,${a})`

const cutout = (ratio) => {
  const w = W * CUTOUT_WIDTH
  const h = w / ratio
  return { x: (W - w) / 2, y: H * CUTOUT_CENTRE_Y - h / 2, w, h, r: w * 0.045 }
}

const roundedRect = ({ x, y, w, h, r }) =>
  `M ${x + r} ${y} H ${x + w - r} A ${r} ${r} 0 0 1 ${x + w} ${y + r} V ${y + h - r}
   A ${r} ${r} 0 0 1 ${x + w - r} ${y + h} H ${x + r} A ${r} ${r} 0 0 1 ${x} ${y + h - r}
   V ${y + r} A ${r} ${r} 0 0 1 ${x + r} ${y} Z`

const corners = ({ x, y, w, h, r }) => {
  const l = w * 0.11
  const o = 14
  const X = x - o,
    Y = y - o,
    X2 = x + w + o,
    Y2 = y + h + o,
    R = r + o
  return [
    `M ${X} ${Y + R + l} V ${Y + R} A ${R} ${R} 0 0 1 ${X + R} ${Y} H ${X + R + l}`,
    `M ${X2 - R - l} ${Y} H ${X2 - R} A ${R} ${R} 0 0 1 ${X2} ${Y + R} V ${Y + R + l}`,
    `M ${X2} ${Y2 - R - l} V ${Y2 - R} A ${R} ${R} 0 0 1 ${X2 - R} ${Y2} H ${X2 - R - l}`,
    `M ${X + R + l} ${Y2} H ${X + R} A ${R} ${R} 0 0 1 ${X} ${Y2 - R} V ${Y2 - R - l}`,
  ]
    .map(
      (d) =>
        `<path d="${d}" fill="none" stroke="${GOLD}" stroke-width="12" stroke-linecap="round"/>`,
    )
    .join("")
}

// Each side drawn to its ICAO 9303 layout, in millimetres: the photo where the zone puts it, the
// MRZ as the specimen's characters at their 2.54 mm pitch on their lines. The cut-out is scaled
// from these sizes, so the frame has the document's own proportions.
const bar = (x, y, w, a = 0.18, h = 1.6) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="${faint(a)}"/>`
const caption = (x, y, w) => bar(x, y, w, 0.1, 0.9)
const field = (x, y, w) => caption(x, y, w * 0.45) + bar(x, y + 1.6, w)
const portrait = (x, y, w, h) => `
  <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1.6" fill="${faint(0.05)}" stroke="${faint(0.45)}" stroke-width="0.45"/>
  <circle cx="${x + w / 2}" cy="${y + h * 0.4}" r="${w * 0.19}" fill="${faint(0.2)}"/>
  <path d="M ${x + w * 0.17} ${y + h - 0.6} C ${x + w * 0.22} ${y + h * 0.64}, ${x + w * 0.78} ${y + h * 0.64}, ${x + w * 0.83} ${y + h - 0.6} Z" fill="${faint(0.2)}"/>`
const mrz = (x, top, lines, docWidth) => {
  const pitch = 2.54
  const band = `<rect x="${x - 2}" y="${top - 3.6}" width="${docWidth - 2 * (x - 2)}" height="${lines.length * 4.3 + 2.4}" rx="1.2" fill="rgba(246,211,143,0.10)"/>`
  return (
    band +
    lines
      .map(
        (line, i) =>
          `<text x="${x}" y="${top + i * 4.3}" font-family="Menlo, Courier New, monospace" font-size="3.3"
               textLength="${line.length * pitch}" lengthAdjust="spacing" fill="${faint(0.5)}">${line.replaceAll("<", "&lt;")}</text>`,
      )
      .join("")
  )
}

const SIDES = {
  cardFront: {
    size: [85.6, 54],
    body: () => `
    ${bar(4, 3.6, 34, 0.3, 2)}
    ${portrait(3.6, 10.5, 24, 31)}
    ${[0, 1, 2, 3, 4, 5].map((i) => field(31, 11 + i * 5.4, [44, 32, 38, 24, 36, 22][i])).join("")}
    ${bar(31, 46, 22, 0.14, 1)}`,
  },
  cardBack: {
    size: [85.6, 54],
    body: () => `
    ${[0, 1, 2].map((i) => field(4, 4 + i * 5.2, [40, 32, 36][i])).join("")}
    <rect x="58" y="4" width="23.6" height="16" rx="1.6" fill="none" stroke="${faint(0.22)}" stroke-width="0.4"/>
    ${mrz(4.7, 41, ["I<UTOD231458907<<<<<<<<<<<<<<<", "7408122F1204159UTO<<<<<<<<<<<6", "ERIKSSON<<ANNA<MARIA<<<<<<<<<<"], 85.6)}`,
  },
  passportPage: {
    size: [125, 88],
    body: () => `
    ${bar(5, 5, 44, 0.3, 2.4)}
    ${portrait(5, 16, 35, 45)}
    ${[0, 1, 2, 3, 4, 5, 6].map((i) => field(46, 16 + i * 6.4, [58, 44, 52, 36, 54, 30, 46][i])).join("")}
    ${mrz(6.6, 76.5, ["P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<", "L898902C36UTO7408122F1204159ZE184226B<<<<<10"], 125)}`,
  },
}

const ratio = (side) => side.size[0] / side.size[1]

const sideDrawing = (side, box) => {
  const s = box.w / side.size[0]
  return `<g transform="translate(${box.x} ${box.y}) scale(${s})">${side.body()}</g>`
}

// A thumb coming in from outside the frame, its tip resting on the card's right margin
const thumb = (box) => {
  const edge = box.x + box.w
  const cy = box.y + box.h * 0.58
  const t = box.h * 0.2
  const tip = edge - t * 0.32
  return `
  <defs><linearGradient id="skin" x1="0" x2="1">
    <stop offset="0" stop-color="#F6D38F" stop-opacity="0.38"/>
    <stop offset="1" stop-color="#F6D38F" stop-opacity="0.12"/>
  </linearGradient></defs>
  <path d="M ${W + 10} ${cy - t * 0.52} L ${tip + t * 0.45} ${cy - t * 0.5}
           C ${tip - t * 0.05} ${cy - t * 0.5}, ${tip - t * 0.05} ${cy + t * 0.5}, ${tip + t * 0.45} ${cy + t * 0.5}
           L ${W + 10} ${cy + t * 0.58}"
        fill="url(#skin)" stroke="${GOLD}" stroke-width="6" stroke-linejoin="round"/>
  <path d="M ${tip + t * 0.62} ${cy - t * 0.3} C ${tip + t * 0.2} ${cy - t * 0.3}, ${tip + t * 0.2} ${cy + t * 0.3}, ${tip + t * 0.62} ${cy + t * 0.3}"
        fill="none" stroke="${GOLD}" stroke-opacity="0.75" stroke-width="5" stroke-linecap="round"/>`
}

const overlay = (side, withThumb) => {
  const box = cutout(ratio(side))
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <path d="M 0 0 H ${W} V ${H} H 0 Z ${roundedRect(box)}" fill="${MASK}" fill-rule="evenodd"/>
  <path d="${roundedRect(box)}" fill="none" stroke="${faint(0.35)}" stroke-width="3"/>
  ${sideDrawing(side, box)}
  ${corners(box)}
  ${withThumb ? thumb(box) : ""}
</svg>`
}

const flip = (side) => {
  const w = 1000,
    h = w / ratio(side)
  const box = { x: 0, y: 0, w, h, r: 44 }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <path d="${roundedRect({ x: 4, y: 4, w: w - 8, h: h - 8, r: 44 })}" fill="rgba(42,55,113,0.9)" stroke="${faint(0.5)}" stroke-width="6"/>
  ${sideDrawing(side, box)}
</svg>`
}

// A card tipping toward you, with the arc it moves along
const tilt = `<svg xmlns="http://www.w3.org/2000/svg" width="192" height="192" viewBox="0 0 192 192">
  <circle cx="96" cy="96" r="92" fill="rgba(20,34,98,0.9)" stroke="rgba(246,211,143,0.5)" stroke-width="3"/>
  <path d="M 56 74 L 128 74 L 140 124 L 44 124 Z" fill="${faint(0.14)}" stroke="white" stroke-width="5" stroke-linejoin="round"/>
  <rect x="58" y="86" width="22" height="26" rx="4" fill="${faint(0.55)}"/>
  <rect x="88" y="90" width="34" height="6" rx="3" fill="${faint(0.55)}"/>
  <rect x="88" y="102" width="26" height="6" rx="3" fill="${faint(0.55)}"/>
  <path d="M 150 52 Q 176 96 150 140" fill="none" stroke="${GOLD}" stroke-width="7" stroke-linecap="round"/>
  <path d="M 140 56 L 151 50 L 155 63" fill="none" stroke="${GOLD}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M 140 136 L 151 142 L 155 129" fill="none" stroke="${GOLD}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`

const blank = `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>`

const files = {
  "overlay-card-front": overlay(SIDES.cardFront, true),
  "overlay-card-back": overlay(SIDES.cardBack, true),
  "overlay-passport-page": overlay(SIDES.passportPage, false),
  "flip-card-front": flip(SIDES.cardFront),
  "flip-card-back": flip(SIDES.cardBack),
  tilt,
  blank,
}
for (const [name, svg] of Object.entries(files)) {
  writeFileSync(`${OUT}/${name}.png`, new Resvg(svg).render().asPng())
}
for (const [name, side] of Object.entries(SIDES)) {
  const box = cutout(ratio(side))
  console.log(
    name,
    "cut-out top",
    (box.y / H).toFixed(4),
    "bottom",
    ((box.y + box.h) / H).toFixed(4),
  )
}
