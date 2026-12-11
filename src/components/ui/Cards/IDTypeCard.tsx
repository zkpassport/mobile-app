import React from "react"
import { View, Text, StyleSheet, TouchableOpacity } from "react-native"
import Ionicons from "@expo/vector-icons/Ionicons"

interface IDTypeCardProps {
  title: string
  description: string
  icon: React.ReactNode
  badge?: React.ReactNode
  /** A short label in the card's top right corner, such as "Recommended" */
  tag?: string
  onPress: () => void
}

export const IDTypeCard: React.FC<IDTypeCardProps> = ({
  title,
  description,
  icon,
  badge,
  tag,
  onPress,
}) => {
  return (
    <TouchableOpacity style={styles.card} onPress={onPress}>
      <View style={styles.iconCircle}>
        {icon}
        {badge && <View style={styles.badge}>{badge}</View>}
      </View>
      <View style={styles.content}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.description}>{description}</Text>
      </View>
      <View style={styles.chevronContainer}>
        <Ionicons name="chevron-forward" size={24} color="#F2DBAE" />
      </View>
      {tag && <Text style={styles.tag}>{tag}</Text>}
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "flex-start",
    backgroundColor: "#2A3771",
    borderRadius: 8,
    paddingVertical: 24,
    paddingHorizontal: 16,
    gap: 24,
    paddingTop: 16,
  },
  iconCircle: {
    width: 40,
    height: 40,
    borderRadius: 28,
    backgroundColor: "#F5D493",
    alignItems: "center",
    justifyContent: "center",
    marginTop: 8,
  },
  badge: {
    position: "absolute",
    right: -6,
    bottom: -4,
    borderRadius: 2,
    borderWidth: 1,
    borderColor: "#2A3771",
    overflow: "hidden",
  },
  content: {
    flex: 1,
  },
  tag: {
    position: "absolute",
    top: 8,
    right: 8,
    fontSize: 11,
    fontWeight: "500",
    color: "#E7E7E7",
    backgroundColor: "rgba(255, 255, 255, 0.1)",
    borderRadius: 4,
    overflow: "hidden",
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  title: {
    fontSize: 20,
    fontWeight: "600",
    color: "white",
    marginBottom: 4,
    // fontFamily: "Inter",
    lineHeight: 28,
    paddingTop: 8,
    paddingLeft: 2,
  },
  description: {
    fontSize: 12,
    color: "#E7E7E7",
    // fontFamily: "Inter",
    fontWeight: "400",
    lineHeight: 18,
    paddingLeft: 2,
  },
  chevronContainer: {
    justifyContent: "center",
    alignItems: "center",
    paddingRight: 8,
    paddingTop: 32,
  },
})
