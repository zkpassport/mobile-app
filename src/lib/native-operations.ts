// import { NativeModules, Platform } from "react-native"
import { AsyncIMT, normaliseHex, poseidon2 } from "@zkpassport/utils"
// const { NativeOperationsModule: NativeOperations } = NativeModules

// The outer proof asks for a path in the same circuit tree for each proof it combines,
// so the last tree is kept instead of being built again for each one
let lastBuiltTree: AsyncIMT | undefined

export async function computeMerkleProof(
  leaves: bigint[],
  index: number,
  height: number,
): Promise<{ root: string; index: number; path: string[] }> {
  if (
    lastBuiltTree?.depth !== height ||
    lastBuiltTree.leaves.length !== leaves.length ||
    lastBuiltTree.leaves.some((leaf, i) => leaf !== leaves[i])
  ) {
    const tree = new AsyncIMT(poseidon2, height, 2)
    await tree.initialize(0, leaves)
    lastBuiltTree = tree
  }
  const proof = lastBuiltTree.createProof(index)
  return {
    root: normaliseHex(BigInt(proof.root)),
    index: proof.leafIndex,
    path: proof.siblings.flat().map((node) => normaliseHex(BigInt(node))),
  }
  /* Platform.OS === "android"
    ? NativeOperations.computeMerkleProof(
        leaves.map((x) => x.toString()),
        index,
        height,
      )
    : await computeMerkleProofTS(leaves, index, height) */
}
