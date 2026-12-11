import { v4 as uuidv4 } from "uuid"
import { DiskStorageService, StorageService } from "@/services/StorageService"

const DEVICE_UUID_KEY = "deviceUuid"

export async function getDeviceUuid(
  storage: StorageService = new DiskStorageService(),
): Promise<string | null> {
  return storage.getItem(DEVICE_UUID_KEY)
}

export async function getOrCreateDeviceUuid(storage: StorageService): Promise<string> {
  const storedDeviceUuid = await getDeviceUuid(storage)
  if (storedDeviceUuid) return storedDeviceUuid

  const deviceUuid = uuidv4()
  await storage.setItem(DEVICE_UUID_KEY, deviceUuid)
  return deviceUuid
}
