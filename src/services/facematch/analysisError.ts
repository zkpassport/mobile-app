import { ZKPassportError } from "@/types/Error"

const ANALYSIS_ERRORS = {
  reference: {
    type: "FACEMATCH_REFERENCE_ERROR",
    message: "FaceMatch failed to load reference embedding",
  },
  detection: {
    type: "FACEMATCH_DETECTION_ERROR",
    message: "FaceMatch live face detection failed",
  },
  embedding: {
    type: "FACEMATCH_EMBEDDING_ERROR",
    message: "FaceMatch live embedding failed",
  },
  capture: {
    type: "FACEMATCH_CAPTURE_ERROR",
    message: "FaceMatch live capture or analysis failed",
  },
} as const

export type FaceMatchAnalysisStage = keyof typeof ANALYSIS_ERRORS

export function createFaceMatchAnalysisError(stage: FaceMatchAnalysisStage, error: unknown) {
  const { type, message } = ANALYSIS_ERRORS[stage]
  const reason = error instanceof Error ? error.message : String(error)
  // The face screen handles these failures itself
  return new ZKPassportError(`${message}: ${reason}`, type, undefined, undefined, {
    showUser: false,
  })
}
