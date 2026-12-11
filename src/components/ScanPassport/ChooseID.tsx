import React, { useMemo, useState } from "react"
import { View, Text, StyleSheet } from "react-native"
import { Colors } from "@/constants/Colors"
import { DocumentType } from "@/types/DocumentInfo"
import { PassportIcon } from "@/assets/images/icons/PassportIcon"
import { IDCardIcon } from "@/assets/images/icons/IDCardIcon"
import { ResidencePermitIcon } from "@/assets/images/icons/ResidencePermitIcon"
import { BackButton, PrimaryButton } from "@/components/ui/Buttons"
import { IDTypeCard } from "@/components/ui/Cards"
import { AlertModal, CheckPassportModal } from "../Modals"
import { OUTER_CONTAINER_TOP_PADDING } from "@/lib/constants"
import { useTranslation } from "react-i18next"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import {
  VerificationMethod,
  VerificationTier,
  getTierForVerificationMethod,
  isVerificationMethodAllowed,
} from "@zkpassport/utils"
import type { AllowedVerificationMethod, CoverageDecision } from "@zkpassport/utils"
import {
  countryName,
  countryOptions,
  coverageTypeOf,
  isAadhaarListed,
  decideForDocument,
  documentOptions,
  type DocumentChoice,
} from "@/lib/documentCoverage"
import { CountryPicker, Flag } from "./CountryPicker"

interface ChooseIDTypeViewProps {
  onBack: () => void
  /** The chip path; the decision says whether the camera is a fallback */
  onSelectIDType: (idType: DocumentType, decision?: CoverageDecision) => void
  /** A document without a chip we can verify is read by camera instead */
  onNoEPassport: (idType: DocumentType, decision?: CoverageDecision) => void
  /** The waiting request's policy; null when no request waits */
  allowedVerificationMethods?: AllowedVerificationMethod[] | null
  requestDomain?: string | null
  /** Answered already on the hosted page */
  initialChoice?: Partial<DocumentChoice> | null
  /** Issuers of the IDs already in the app, suggested at the top of the country list */
  heldCountries?: string[]
  /** The user adds the document although the waiting request can't use it */
  onAddAnyway?: (idType: DocumentType, decision: CoverageDecision) => void
  /** So the parent can bring the user back to the list rather than the country step */
  onCountryChange?: (country: string | null) => void
  /** The user has no ID the waiting request can use: the request is told and let go */
  onNoneForRequest?: () => void
  onSelectAadhaar?: () => void
}

type ViewState = "country" | "list" | "blocked" | "check-modal" | "none"

type Blocked = {
  reason: "chipless" | "chipUnverifiable" | "policy" | "unsupported"
  /** The table's decision, when there was one to add the document under anyway */
  decision?: CoverageDecision
}

const TEXT_KEYS: Record<DocumentType, { title: string; description: string }> = {
  [DocumentType.PASSPORT]: {
    title: "scanning.chooseIDType.passport.title",
    description: "scanning.chooseIDType.passport.description",
  },
  [DocumentType.ID_CARD]: {
    title: "scanning.chooseIDType.idCard.title",
    description: "scanning.chooseIDType.idCard.description",
  },
  [DocumentType.RESIDENCE_PERMIT]: {
    title: "scanning.chooseIDType.residencePermit.title",
    description: "scanning.chooseIDType.residencePermit.description",
  },
  [DocumentType.DRIVING_LICENSE]: {
    title: "scanning.chooseIDType.drivingLicense.title",
    description: "scanning.chooseIDType.drivingLicense.description",
  },
  [DocumentType.OTHER]: {
    title: "scanning.chooseIDType.idCard.title",
    description: "scanning.chooseIDType.idCard.description",
  },
}

const Icon = ({ idType }: { idType: DocumentType }) => {
  switch (idType) {
    case DocumentType.PASSPORT:
      return <PassportIcon width={24} height={24} />
    case DocumentType.RESIDENCE_PERMIT:
      return <ResidencePermitIcon width={24} height={24} />
    default:
      return <IDCardIcon width={24} height={24} />
  }
}

/**
 * An ID that can be verified at the highest tier: read from its chip, which the chip question
 * may still have to confirm. A request gets the strongest proof from these.
 */
const isRecommended = (decision?: CoverageDecision) =>
  !!decision &&
  (decision.outcome === "ask_chip" ||
    decision.paths.some(
      (path) => getTierForVerificationMethod(path.scheme) === VerificationTier.GOVERNMENT_SIGNED,
    ))

/** The documents to offer for a country the table doesn't list: the chip question decides */
const UNLISTED_OPTIONS = [
  DocumentType.PASSPORT,
  DocumentType.ID_CARD,
  DocumentType.RESIDENCE_PERMIT,
].map((idType) => ({ idType, name: null as string | null }))

export const ChooseIDTypeView: React.FC<ChooseIDTypeViewProps> = ({
  onBack,
  onSelectIDType,
  onNoEPassport,
  allowedVerificationMethods = null,
  requestDomain = null,
  initialChoice = null,
  heldCountries,
  onAddAnyway,
  onCountryChange,
  onNoneForRequest,
  onSelectAadhaar,
}) => {
  const { t } = useTranslation()
  const [country, setCountry] = useState<string | null>(initialChoice?.country ?? null)
  const [view, setView] = useState<ViewState>(initialChoice?.country ? "list" : "country")
  const [selectedIDType, setSelectedIDType] = useState<DocumentType | null>(null)
  // What the chip question stands in for: the table's own question, or no table at all
  const [question, setQuestion] = useState<"chip" | "unknown">("unknown")
  const [blocked, setBlocked] = useState<Blocked | null>(null)
  const insets = useSafeAreaInsets()

  // The documents of the country the app can read, or every kind when it is not listed
  const options = useMemo(
    () => (country ? documentOptions(country, allowedVerificationMethods) : UNLISTED_OPTIONS),
    [country, allowedVerificationMethods],
  )
  const recommended = (option: (typeof options)[number]) =>
    isRecommended((option as { decision?: CoverageDecision }).decision)

  const optionCard = (option: (typeof options)[number]) => (
    <IDTypeCard
      key={option.idType}
      title={option.name ?? t(TEXT_KEYS[option.idType].title)}
      description={t(TEXT_KEYS[option.idType].description)}
      icon={<Icon idType={option.idType} />}
      badge={country ? <Flag code={country} size={12} /> : undefined}
      tag={recommended(option) ? t("scanning.chooseIDType.recommended") : undefined}
      onPress={() => handleSelect(option.idType)}
    />
  )

  const handleCountry = (code: string | null) => {
    setCountry(code)
    onCountryChange?.(code)
    setView(
      code && documentOptions(code, allowedVerificationMethods).length === 0 ? "none" : "list",
    )
  }

  const nameOf = (idType: DocumentType) =>
    options.find((option) => option.idType === idType)?.name ?? t(TEXT_KEYS[idType].title)

  /**
   * A document the table knows takes the path it decides. One from a country not listed goes
   * through the chip question, as does one from a country with both kinds.
   */
  const routeDocument = (idType: DocumentType, hasChip?: boolean) => {
    const documentType = coverageTypeOf(idType)
    if (!country || !documentType) {
      setQuestion("unknown")
      setView("check-modal")
      return
    }
    const decision = decideForDocument(
      { country, documentType, hasChip },
      allowedVerificationMethods,
    )
    switch (decision.outcome) {
      case "unknown":
        setQuestion("unknown")
        setView("check-modal")
        return
      case "ask_chip":
        setQuestion("chip")
        setView("check-modal")
        return
      case "proceed":
        if (decision.paths[0].method === "nfc") onSelectIDType(idType, decision)
        else onNoEPassport(idType, decision)
        return
      case "rejected_by_policy":
        setBlocked({
          decision,
          reason:
            decision.chip === "none"
              ? "chipless"
              : decision.chip !== "unknown" && !decision.chipVerifiable
                ? "chipUnverifiable"
                : "policy",
        })
        setView("blocked")
        return
      case "unsupported":
        setBlocked({ decision, reason: "unsupported" })
        setView("blocked")
        return
    }
  }

  const handleSelect = (idType: DocumentType) => {
    setSelectedIDType(idType)
    routeDocument(idType, initialChoice?.hasChip)
  }

  const handleConfirm = () => {
    if (!selectedIDType) return
    if (question === "chip") routeDocument(selectedIDType, true)
    else onSelectIDType(selectedIDType)
  }

  const handleDecline = () => {
    setView("list")
    if (!selectedIDType) return
    if (question === "chip") routeDocument(selectedIDType, false)
    // A document without a chip can still be read by camera, where its MRZ and the device attest it
    else if (coverageTypeOf(selectedIDType) !== null) {
      onNoEPassport(selectedIDType)
    } else {
      setBlocked({ reason: "unsupported" })
      setView("blocked")
    }
  }

  const handleBack = () => {
    switch (view) {
      case "country":
        onBack()
        return
      case "list":
        setView("country")
        return
      default:
        setView("list")
    }
  }

  const blockedText = (block: Blocked) => {
    const values = {
      domain: requestDomain ?? "",
      country: country ? countryName(country) : t("scanning.chooseIDType.blocked.yourCountry"),
      document: (selectedIDType ? nameOf(selectedIDType) : "").toLowerCase(),
    }
    return {
      title: t(`scanning.chooseIDType.blocked.${block.reason}.title`, values),
      description: t(`scanning.chooseIDType.blocked.${block.reason}.description`, values),
    }
  }

  const countryValues = { country: country ? countryName(country) : "" }
  const offerAadhaar =
    !!onSelectAadhaar &&
    country === "IND" &&
    (__DEV__ || isAadhaarListed()) &&
    (!allowedVerificationMethods ||
      isVerificationMethodAllowed(VerificationMethod.UIDAI_AADHAAR, allowedVerificationMethods))

  return (
    <View style={[styles.safeArea, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={styles.container}>
        <View style={styles.backButton}>
          <BackButton onPress={handleBack} text={t("scanning.back")} />
        </View>

        {view === "country" && (
          <View style={styles.content}>
            <Text style={styles.title}>{t("scanning.chooseCountry.title")}</Text>
            <Text style={styles.subtitle}>{t("scanning.chooseCountry.description")}</Text>
            <CountryPicker options={countryOptions(heldCountries)} onSelect={handleCountry} />
          </View>
        )}

        {(view === "list" || view === "check-modal" || view === "none") && (
          <View style={styles.content}>
            <Text style={styles.title}>{t("scanning.chooseIDType.title")}</Text>
            {country && (
              <Text style={styles.subtitle}>
                {t("scanning.chooseIDType.issuedBy", countryValues)}
              </Text>
            )}

            <View style={styles.optionsContainer}>
              {options.filter(recommended).map(optionCard)}
              {offerAadhaar && (
                <IDTypeCard
                  title={t("scanning.chooseIDType.aadhaar.title")}
                  description={t("scanning.chooseIDType.aadhaar.description")}
                  icon={<IDCardIcon width={24} height={24} />}
                  badge={<Flag code="IND" size={12} />}
                  tag={t("scanning.chooseIDType.recommended")}
                  onPress={onSelectAadhaar}
                />
              )}
              {options.filter((option) => !recommended(option)).map(optionCard)}
            </View>
            {country && (
              <View style={styles.bottomSection}>
                <PrimaryButton
                  text={t("scanning.chooseIDType.noneOfThese")}
                  onPress={() => setView("none")}
                  primary={false}
                  borderless
                />
              </View>
            )}
          </View>
        )}

        <AlertModal
          visible={view === "none"}
          title={t(
            options.length === 0
              ? "scanning.chooseIDType.none.emptyTitle"
              : "scanning.chooseIDType.none.title",
            countryValues,
          )}
          description={t(
            options.length === 0
              ? "scanning.chooseIDType.none.emptyDescription"
              : "scanning.chooseIDType.none.description",
            countryValues,
          )}
          buttonText={t(
            requestDomain
              ? "scanning.chooseIDType.none.close"
              : "scanning.chooseIDType.none.chooseCountry",
          )}
          buttonText2={requestDomain ? t("scanning.chooseIDType.none.chooseCountry") : undefined}
          onAccept={() => (requestDomain ? onNoneForRequest?.() : setView("country"))}
          onClose={() =>
            setView(requestDomain ? "country" : options.length === 0 ? "country" : "list")
          }
        />

        {view === "blocked" && blocked && (
          <View style={styles.content}>
            <Text style={styles.title}>{blockedText(blocked).title}</Text>
            <Text style={styles.subtitle}>{blockedText(blocked).description}</Text>
            <View style={styles.bottomSection}>
              <PrimaryButton text={t("chooseAnotherID")} onPress={() => setView("list")} primary />
              {blocked.reason !== "unsupported" && blocked.decision && onAddAnyway && (
                <View style={styles.secondaryButton}>
                  <PrimaryButton
                    text={t("scanning.chooseIDType.blocked.addAnyway")}
                    onPress={() =>
                      selectedIDType &&
                      blocked.decision &&
                      onAddAnyway(selectedIDType, blocked.decision)
                    }
                    primary={false}
                  />
                </View>
              )}
            </View>
          </View>
        )}

        <CheckPassportModal
          visible={view === "check-modal"}
          onClose={() => setView("list")}
          onConfirm={handleConfirm}
          onDecline={handleDecline}
          idType={selectedIDType as DocumentType}
        />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: Colors.dark.background,
  },
  container: {
    flex: 1,
    backgroundColor: Colors.dark.background,
    paddingTop: OUTER_CONTAINER_TOP_PADDING,
    paddingBottom: 24,
    paddingHorizontal: 16,
  },
  backButton: {
    paddingVertical: 16,
  },
  content: {
    flex: 1,
  },
  title: {
    fontSize: 24,
    fontWeight: "600",
    color: "#FBFBFB",
    marginBottom: 24,
    marginTop: 30,
    // fontFamily: "Inter",
    lineHeight: 32,
  },
  subtitle: {
    fontSize: 15,
    color: "#E7E7E7",
    lineHeight: 22,
    marginTop: -12,
    marginBottom: 20,
  },
  optionsContainer: {
    gap: 16,
  },
  bottomSection: {
    flex: 1,
    justifyContent: "flex-end",
    gap: 12,
  },
  secondaryButton: {},
})
