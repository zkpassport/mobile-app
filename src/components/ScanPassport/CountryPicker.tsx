import React, { useMemo, useState } from "react"
import { View, Text, TextInput, FlatList, TouchableOpacity, StyleSheet } from "react-native"
import CountryFlag from "react-native-country-flag"
import { countryCodeAlpha3ToAlpha2 } from "@zkpassport/utils"
import type { CountryOption } from "@/lib/documentCoverage"
import { useTranslation } from "react-i18next"
import Ionicons from "@expo/vector-icons/Ionicons"

interface CountryPickerProps {
  options: CountryOption[]
  /** null when the country is not listed */
  onSelect: (code: string | null) => void
}

export const NOT_LISTED = "__not_listed__"

export const CountryPicker: React.FC<CountryPickerProps> = ({ options, onSelect }) => {
  const { t } = useTranslation()
  const [search, setSearch] = useState("")

  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase()
    const matching = needle
      ? options.filter(
          (option) =>
            option.name.toLowerCase().includes(needle) || option.code.toLowerCase() === needle,
        )
      : options
    const rows: (CountryOption & { header?: string })[] = [
      ...matching,
      { code: NOT_LISTED, name: t("scanning.chooseCountry.notListed") },
    ]
    if (needle || !rows[0].suggested) return rows
    return rows.map((row, index) =>
      index === 0
        ? { ...row, header: t("scanning.chooseCountry.suggested") }
        : !row.suggested && rows[index - 1].suggested
          ? { ...row, header: t("scanning.chooseCountry.allCountries") }
          : row,
    )
  }, [options, search, t])

  return (
    <View style={styles.container}>
      <View style={styles.searchBox}>
        <Ionicons name="search" size={18} color="#A9B3D6" />
        <TextInput
          style={styles.searchInput}
          placeholder={t("scanning.chooseCountry.search")}
          placeholderTextColor="#A9B3D6"
          value={search}
          onChangeText={setSearch}
          autoCorrect={false}
          autoCapitalize="none"
          testID="country-search"
        />
      </View>
      <FlatList
        data={rows}
        keyExtractor={(item) => item.code}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={20}
        renderItem={({ item }) => (
          <>
            {item.header && <Text style={styles.header}>{item.header}</Text>}
            <TouchableOpacity
              style={styles.row}
              onPress={() => onSelect(item.code === NOT_LISTED ? null : item.code)}
              testID={`country-${item.code}`}
            >
              <View style={styles.flag}>
                {item.code !== NOT_LISTED && <Flag code={item.code} />}
              </View>
              <Text style={styles.name}>{item.name}</Text>
              <Ionicons name="chevron-forward" size={20} color="#F2DBAE" />
            </TouchableOpacity>
          </>
        )}
      />
    </View>
  )
}

export function Flag({ code, size = 20 }: { code: string; size?: number }) {
  const alpha2 = countryCodeAlpha3ToAlpha2(code)
  if (!alpha2 || alpha2.length !== 2) return null
  return <CountryFlag isoCode={alpha2} size={size} />
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#2A3771",
    borderRadius: 8,
    paddingHorizontal: 12,
    marginBottom: 12,
  },
  searchInput: {
    flex: 1,
    color: "white",
    fontSize: 16,
    paddingVertical: 12,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#3B4A8A",
  },
  header: {
    color: "#A9B3D6",
    fontSize: 12,
    fontWeight: "600",
    textTransform: "uppercase",
    letterSpacing: 0.5,
    paddingTop: 16,
    paddingBottom: 4,
  },
  flag: {
    width: 28,
    alignItems: "center",
  },
  name: {
    flex: 1,
    color: "white",
    fontSize: 16,
  },
})
