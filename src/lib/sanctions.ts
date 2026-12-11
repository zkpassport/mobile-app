import { AsyncOrderedMT, poseidon2, SanctionsBuilder } from "@zkpassport/utils"
import type { RegistryClient } from "@zkpassport/registry"

let cached: { root: string; builder: SanctionsBuilder } | undefined

/**
 * Get a sanctions builder for the latest sanctions root of the Sanctions Registry that a registry
 * client reads.
 *
 * The tree published for that root is downloaded once and kept in memory until the registry
 * reports a new root. When the root lookup or the download fails, the builder is created from
 * the fixed all_sanctions_tree file instead, as released app versions do, and is not kept.
 */
export async function getSanctionsBuilder(
  registryClient: RegistryClient,
): Promise<SanctionsBuilder> {
  try {
    const root = await registryClient.getLatestSanctionsRoot()

    if (cached && cached.root === root) {
      return cached.builder
    }

    const { serialised } = await registryClient.getSanctionsTree(root)
    const tree = await AsyncOrderedMT.fromSerialized(serialised, poseidon2)
    const builder = new SanctionsBuilder(tree)

    cached = { root, builder }
    return builder
  } catch (error) {
    console.warn("Falling back to the fixed sanctions tree:", error)
    return SanctionsBuilder.create()
  }
}
