import React, { useState } from "react"
import { View, Text, StyleSheet, TouchableOpacity, Platform } from "react-native"
import { Check, ChevronDown, ChevronUp, X } from "lucide-react-native"
import { Trans, useTranslation } from "react-i18next"
import type { CheckItem, CheckStatus, LabeledValue, RequestedItems } from "@/lib/requestedItems"

const colors = {
  card: "#1A2655",
  cardBorder: "rgba(255, 255, 255, 0.06)",
  highlightBorder: "rgba(245, 213, 152, 0.4)",
  divider: "rgba(255, 255, 255, 0.07)",
  met: "#5CCFA1",
  notMet: "#E6657E",
  title: "#F0F2FC",
  value: "#FFFFFF",
  label: "#C7CDEA",
  muted: "#9AA4D4",
}

const MAX_VALUE_LENGTH_ON_ONE_LINE = 24

const statusColors: Record<CheckStatus, string> = {
  met: colors.met,
  notMet: colors.notMet,
  pending: colors.met,
}

interface RequestedInfoProps {
  items: RequestedItems
  recipient: string
}

export const RequestedInfo: React.FC<RequestedInfoProps> = ({ items, recipient }) => {
  const { t } = useTranslation()
  const { shared, checks, attached } = items

  const nothingRevealed = shared.length === 0

  return (
    <View style={styles.container}>
      {shared.length > 0 && (
        <Section title={t("requested.sharedTitle", { name: recipient })} highlighted>
          {shared.map((row, index) => (
            <ValueRow key={row.label} row={row} isFirst={index === 0} />
          ))}
        </Section>
      )}

      {checks.length > 0 && (
        <Section
          title={t("requested.checksTitle")}
          hint={
            <Trans
              i18nKey={
                nothingRevealed ? "requested.checksHintNothingRevealed" : "requested.checksHint"
              }
              components={{ bold: <Text style={styles.sectionHintBold} /> }}
            />
          }
        >
          {checks.map((check, index) => (
            <CheckRow key={check.label} check={check} isFirst={index === 0} />
          ))}
        </Section>
      )}

      {attached.length > 0 && (
        <Section title={t("requested.attachedTitle")}>
          {attached.map((row, index) => (
            <ValueRow key={row.label} row={row} isFirst={index === 0} />
          ))}
        </Section>
      )}
    </View>
  )
}

const Section: React.FC<{
  title: string
  hint?: React.ReactNode
  highlighted?: boolean
  children: React.ReactNode
}> = ({ title, hint, highlighted = false, children }) => (
  <View style={styles.section}>
    <Text style={styles.sectionTitle}>{title}</Text>
    {hint && <Text style={styles.sectionHint}>{hint}</Text>}
    <View style={[styles.card, highlighted && styles.highlightedCard]}>{children}</View>
  </View>
)

const ValueRow: React.FC<{ row: LabeledValue; isFirst: boolean }> = ({ row, isFirst }) => {
  const isLong = row.value.length > MAX_VALUE_LENGTH_ON_ONE_LINE
  const isUnbroken = isLong && !/\s/.test(row.value)
  const stacked = isLong && !isUnbroken

  return (
    <View style={[stacked ? styles.stackedRow : styles.row, !isFirst && styles.rowDivider]}>
      <Text style={[styles.label, stacked && styles.stackedText, isUnbroken && styles.shortLabel]}>
        {row.label}
      </Text>
      {row.value !== "" && (
        <Text
          style={[styles.value, stacked && styles.stackedText, isUnbroken && styles.unbrokenValue]}
          numberOfLines={isUnbroken ? 1 : undefined}
          ellipsizeMode="middle"
        >
          {row.value}
        </Text>
      )}
    </View>
  )
}

const CheckRow: React.FC<{ check: CheckItem; isFirst: boolean }> = ({ check, isFirst }) => {
  const [showDetail, setShowDetail] = useState(check.status === "notMet")
  const Chevron = showDetail ? ChevronUp : ChevronDown

  return (
    <TouchableOpacity
      style={[styles.row, !isFirst && styles.rowDivider]}
      onPress={() => setShowDetail(!showDetail)}
      disabled={!check.detail}
      activeOpacity={0.7}
    >
      <StatusMark status={check.status} />
      <View style={styles.rowText}>
        <Text style={[styles.rowLabel, check.status === "notMet" && styles.rowLabelNotMet]}>
          {check.label}
        </Text>
        {check.detail && showDetail && <Text style={styles.caption}>{check.detail}</Text>}
      </View>
      {check.detail && <Chevron size={18} color={colors.muted} />}
    </TouchableOpacity>
  )
}

const StatusMark: React.FC<{ status: CheckStatus }> = ({ status }) => {
  const color = statusColors[status]
  return (
    <View style={[styles.statusMark, { backgroundColor: `${color}24` }]}>
      {status === "notMet" ? (
        <X size={12} color={color} strokeWidth={3} />
      ) : (
        <Check size={12} color={color} strokeWidth={3} />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    gap: 28,
  },
  section: {
    gap: 12,
  },
  sectionTitle: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: "700",
    color: colors.title,
  },
  sectionHint: {
    fontSize: 13,
    lineHeight: 18,
    color: colors.muted,
    marginTop: -8,
  },
  sectionHintBold: {
    fontWeight: "600",
    color: colors.label,
  },
  card: {
    backgroundColor: colors.card,
    borderColor: colors.cardBorder,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
  },
  highlightedCard: {
    borderColor: colors.highlightBorder,
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    paddingVertical: 14,
  },
  stackedRow: {
    paddingVertical: 14,
    gap: 4,
  },
  stackedText: {
    flex: 0,
    textAlign: "left",
  },
  rowDivider: {
    borderTopWidth: 1,
    borderTopColor: colors.divider,
  },
  rowText: {
    flex: 1,
    gap: 6,
  },
  rowLabel: {
    flex: 1,
    fontSize: 15,
    lineHeight: 21,
    fontWeight: "500",
    color: colors.title,
  },
  rowLabelNotMet: {
    color: colors.notMet,
  },
  label: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "500",
    color: colors.label,
  },
  value: {
    flex: 1.2,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
    color: colors.value,
    textAlign: "right",
  },
  shortLabel: {
    flex: 0,
  },
  unbrokenValue: {
    flex: 1,
    fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }),
    fontSize: 13,
    fontWeight: "500",
  },
  caption: {
    fontSize: 13,
    lineHeight: 18,
    color: colors.muted,
  },
  statusMark: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 1,
  },
})
