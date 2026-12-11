import { isAppFault, type AppExit } from "@/lib/appExit"

const exit = (reason: string, foreground: boolean): AppExit => ({
  reason,
  description: null,
  foreground,
  at: "2026-11-27T04:21:00.000Z",
})

describe("isAppFault", () => {
  it("counts crashes and on-screen memory kills, not the user or Android closing the app", () => {
    expect(isAppFault(exit("CRASH_NATIVE", false))).toBe(true)
    expect(isAppFault(exit("LOW_MEMORY", true))).toBe(true)
    expect(isAppFault(exit("LOW_MEMORY", false))).toBe(false)
    expect(isAppFault(exit("OTHER", true))).toBe(false)
    expect(isAppFault(exit("USER_REQUESTED", true))).toBe(false)
  })
})
