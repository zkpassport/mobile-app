import type { MySettings } from "@/context/SettingsContext"

type ProofRunState = Pick<
  MySettings,
  | "generatingBaseSubproofs"
  | "circuitBeingProven"
  | "startedGeneratingBaseSubproofsAt"
  | "currentProofGenerationProgress"
  | "cleanExitDuringProofGeneration"
>

export function staleProofRunReset(settings: Partial<ProofRunState>): ProofRunState | null {
  const runLeftOver =
    !!settings.generatingBaseSubproofs ||
    !!settings.circuitBeingProven ||
    !!settings.currentProofGenerationProgress
  if (!runLeftOver) return null
  return {
    generatingBaseSubproofs: false,
    circuitBeingProven: "",
    startedGeneratingBaseSubproofsAt: 0,
    currentProofGenerationProgress: undefined,
    cleanExitDuringProofGeneration: false,
  }
}
