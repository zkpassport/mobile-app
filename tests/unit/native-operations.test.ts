import { AsyncIMT, computeMerkleProof as buildTreeAndGetProof } from "@zkpassport/utils"
import { computeMerkleProof } from "@/lib/native-operations"

describe("computeMerkleProof", () => {
  it("gives the same proofs as building the tree each time, also after the leaves change", async () => {
    const firstList = [1n, 2n, 3n, 4n, 5n]
    const sameLengthOtherValues = [9n, 8n, 7n, 6n, 5n]
    const shorterList = [6n, 7n, 8n]
    for (const [leaves, index] of [
      [firstList, 0],
      [firstList, 4],
      [sameLengthOtherValues, 2],
      [shorterList, 1],
    ] as const) {
      expect(await computeMerkleProof(leaves, index, 12)).toEqual(
        await buildTreeAndGetProof(leaves, index, 12),
      )
    }
  })

  it("builds the tree again only once the leaves change", async () => {
    const leaves = [1n, 2n, 3n, 4n, 5n]
    await computeMerkleProof(leaves, 0, 12)

    const buildTree = jest.spyOn(AsyncIMT.prototype, "initialize")
    await computeMerkleProof(leaves, 1, 12)
    expect(buildTree).not.toHaveBeenCalled()

    await computeMerkleProof([6n, 7n, 8n], 1, 12)
    expect(buildTree).toHaveBeenCalledTimes(1)
  })
})
