import Foundation

// BAC/PACE key derivation from document number + dates, ported from
// zkpassport-mobile-app ios/PassportReaderModule.swift
enum MRZKey {
    static func make(passportNumber: String, dateOfBirth: String, dateOfExpiry: String) -> String {
        let pptNr = pad(passportNumber, fieldLength: 9)
        let dob = pad(dateOfBirth, fieldLength: 6)
        let exp = pad(dateOfExpiry, fieldLength: 6)
        return "\(pptNr)\(checksum(pptNr))\(dob)\(checksum(dob))\(exp)\(checksum(exp))"
    }

    private static func pad(_ value: String, fieldLength: Int) -> String {
        value.count < fieldLength ? value + String(repeating: "<", count: fieldLength - value.count) : value
    }

    static func checksum(_ checkString: String) -> Int {
        let characterDict = ["0": "0", "1": "1", "2": "2", "3": "3", "4": "4", "5": "5", "6": "6", "7": "7", "8": "8", "9": "9", "<": "0", " ": "0", "A": "10", "B": "11", "C": "12", "D": "13", "E": "14", "F": "15", "G": "16", "H": "17", "I": "18", "J": "19", "K": "20", "L": "21", "M": "22", "N": "23", "O": "24", "P": "25", "Q": "26", "R": "27", "S": "28", "T": "29", "U": "30", "V": "31", "W": "32", "X": "33", "Y": "34", "Z": "35"]

        var sum = 0
        var m = 0
        let multipliers: [Int] = [7, 3, 1]
        for c in checkString {
            guard let lookup = characterDict["\(c)"], let number = Int(lookup) else { return 0 }
            sum += number * multipliers[m]
            m = (m + 1) % 3
        }
        return sum % 10
    }
}
