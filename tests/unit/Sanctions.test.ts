import { AsyncOrderedMT, poseidon2, SanctionsBuilder } from "@zkpassport/utils"
import type { RegistryClient } from "@zkpassport/registry"
import { getSanctionsBuilder } from "@/lib/sanctions"

// The serialised tree published for each root
const publishedTrees: Record<string, string[][]> = {}
const getSanctionsTree = jest.fn(async (root: string) => {
  if (!publishedTrees[root]) {
    throw new Error(`No tree published for ${root}`)
  }
  return { root, serialised: publishedTrees[root] }
})

/** A chain's registry, reporting the latest root published to it */
type Registry = { latestRoot?: string; client: RegistryClient }

function createRegistry(): Registry {
  const registry: Registry = {
    client: {
      getLatestSanctionsRoot: async () => registry.latestRoot,
      getSanctionsTree,
    } as unknown as RegistryClient,
  }
  return registry
}

// Every tree gets its own leaves so no test reuses a root cached by an earlier one
let nextLeaf = 1n

async function publishTree(...registries: Registry[]): Promise<string> {
  const tree = await AsyncOrderedMT.create(4, poseidon2)
  await tree.initializeAndSort([nextLeaf++, nextLeaf++, nextLeaf++])

  const root = `0x${tree.root.toString(16).padStart(64, "0")}`
  publishedTrees[root] = tree.serialize()
  for (const registry of registries) {
    registry.latestRoot = root
  }
  return root
}

beforeEach(() => {
  getSanctionsTree.mockClear()
})

describe("getSanctionsBuilder", () => {
  test("proves against the latest root of the given registry", async () => {
    const mainnet = createRegistry()
    const sepolia = createRegistry()
    const mainnetRoot = await publishTree(mainnet)
    const sepoliaRoot = await publishTree(sepolia)

    const mainnetBuilder = await getSanctionsBuilder(mainnet.client)
    const sepoliaBuilder = await getSanctionsBuilder(sepolia.client)

    expect(mainnetBuilder.getRoot()).toBe(mainnetRoot)
    expect(sepoliaBuilder.getRoot()).toBe(sepoliaRoot)
  })

  test("keeps the tree while the registry reports the same root", async () => {
    const mainnet = createRegistry()
    await publishTree(mainnet)

    const first = await getSanctionsBuilder(mainnet.client)
    const second = await getSanctionsBuilder(mainnet.client)

    expect(second).toBe(first)
    expect(getSanctionsTree).toHaveBeenCalledTimes(1)
  })

  test("keeps the tree for a root that another chain's registry reports too", async () => {
    const mainnet = createRegistry()
    const base = createRegistry()
    await publishTree(mainnet, base)

    const mainnetBuilder = await getSanctionsBuilder(mainnet.client)
    const baseBuilder = await getSanctionsBuilder(base.client)

    expect(baseBuilder).toBe(mainnetBuilder)
    expect(getSanctionsTree).toHaveBeenCalledTimes(1)
  })

  test("downloads the tree again when the registry reports a new root", async () => {
    const mainnet = createRegistry()
    const previousRoot = await publishTree(mainnet)
    const previous = await getSanctionsBuilder(mainnet.client)

    const newRoot = await publishTree(mainnet)
    const current = await getSanctionsBuilder(mainnet.client)

    expect(previous.getRoot()).toBe(previousRoot)
    expect(current.getRoot()).toBe(newRoot)
    expect(getSanctionsTree).toHaveBeenCalledTimes(2)
  })

  test("falls back to the fixed sanctions tree when the download fails, without keeping it", async () => {
    const mainnet = createRegistry()
    const root = await publishTree(mainnet)
    const serialised = publishedTrees[root]
    delete publishedTrees[root]
    const fixedBuilder = new SanctionsBuilder(
      await AsyncOrderedMT.fromSerialized(serialised, poseidon2),
    )
    const create = jest.spyOn(SanctionsBuilder, "create").mockResolvedValue(fixedBuilder)

    try {
      expect(await getSanctionsBuilder(mainnet.client)).toBe(fixedBuilder)

      publishedTrees[root] = serialised
      const registryBuilder = await getSanctionsBuilder(mainnet.client)

      expect(registryBuilder).not.toBe(fixedBuilder)
      expect(registryBuilder.getRoot()).toBe(root)
    } finally {
      create.mockRestore()
    }
  })
})
