import AsyncStorage from "@react-native-async-storage/async-storage"
import { getOrCreateDeviceUuid } from "@/lib/deviceUuid"
import { DiskStorageService } from "@/services/StorageService"

describe("getOrCreateDeviceUuid", () => {
  const storage = new DiskStorageService()

  beforeEach(async () => {
    await AsyncStorage.clear()
  })

  it("saves the uuid it creates and reuses it on the next call", async () => {
    const createdUuid = await getOrCreateDeviceUuid(storage)

    expect(await AsyncStorage.getItem("deviceUuid")).toBe(createdUuid)
    expect(await getOrCreateDeviceUuid(storage)).toBe(createdUuid)
  })
})
