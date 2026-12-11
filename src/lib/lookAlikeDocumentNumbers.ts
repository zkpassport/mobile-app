const LOOK_ALIKES: Record<string, string> = {
  "L": "1",
  "1": "L",
  "G": "6",
  "6": "G",
  "I": "8",
  "8": "I",
  "S": "8",
  "J": "9",
  "9": "J",
  "O": "4",
  "4": "O",
}

const MAX_SWAPPED_POSITIONS = 4

export function lookAlikeDocumentNumbers(documentNumber: string): string[] {
  const characters = [...documentNumber]
  const positions = characters
    .map((character, index) => (LOOK_ALIKES[character] ? index : -1))
    .filter((index) => index >= 0)
    .slice(0, MAX_SWAPPED_POSITIONS)
  const swapCount = (mask: number) => mask.toString(2).replaceAll("0", "").length
  return Array.from({ length: (1 << positions.length) - 1 }, (_, i) => i + 1)
    .sort((a, b) => swapCount(a) - swapCount(b))
    .map((mask) =>
      characters
        .map((character, index) => {
          const bit = positions.indexOf(index)
          return bit >= 0 && mask & (1 << bit) ? LOOK_ALIKES[character] : character
        })
        .join(""),
    )
}
