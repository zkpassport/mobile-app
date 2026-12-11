import { useLocalSearchParams, useRouter } from "expo-router"
import ScanPassportView from "@/components/ScanPassportView"
import { DocumentType } from "@/types/DocumentInfo"

export default function ScanPassportRoute() {
  const router = useRouter()
  const { initialStep, documentType, replaceId } = useLocalSearchParams<{
    initialStep?: string
    documentType?: DocumentType
    replaceId?: string
  }>()

  const handleFinish = () => {
    router.replace("/")
  }

  const handleCancel = () => {
    if (router.canGoBack()) {
      router.back()
    } else {
      router.replace("/")
    }
  }

  return (
    <ScanPassportView
      initialStep={(initialStep as any) || "CHOOSE_ID_TYPE"}
      initialDocumentType={documentType}
      replaceId={replaceId}
      onFinish={handleFinish}
      onCancel={handleCancel}
    />
  )
}
