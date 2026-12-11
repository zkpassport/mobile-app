package app.zkpassport.zkpassport.mrzscan

/**
 * Accepts an MRZ only when its check digits pass exactly as read. Nothing is guessed, because a wrong
 * value passes a check digit 1 time in 10. The iOS app has the same parser: change both together.
 */
object MRZParser {
    const val TD3_LINE_LENGTH = 44
    const val TD1_LINE_LENGTH = 30
    private const val MRZ_CHARACTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<"
    private val DIGIT_SHAPES = mapOf(
        'O' to '0', 'Q' to '0', 'D' to '0', 'I' to '1', 'L' to '1',
        'Z' to '2', 'B' to '8', 'S' to '5', 'G' to '6',
    )

    /** The MRZ lines joined by line breaks, or null. Lines are read top to bottom and must have the exact length. */
    fun parse(lines: List<String>): String? {
        val cleaned = lines.mapNotNull(::clean)
        return parseTD3(cleaned) ?: parseTD1(cleaned)
    }

    /** The line without spaces, or null when it has a character an MRZ cannot have */
    fun clean(line: String): String? {
        val text = line.uppercase().replace(" ", "")
        return text.takeIf { it.all { char -> char in MRZ_CHARACTERS } }
    }

    // Line 2: document number at 0-8 with its check digit at 9, birth date at 13-18 with 19,
    // expiry date at 21-26 with 27. Line 1 starts with P.
    private fun parseTD3(lines: List<String>): String? {
        for (i in 1 until lines.size) {
            val first = lines[i - 1]
            val second = lines[i]
            if (first.length != TD3_LINE_LENGTH || second.length != TD3_LINE_LENGTH || first[0] != 'P') continue
            val birthDate = date(second.substring(13, 19), second[19], unknownParts = true) ?: continue
            val expiryDate = date(second.substring(21, 27), second[27]) ?: continue
            val number = second.substring(0, 9)
            // A filler inside the number is a misread: K and < give the same check digit
            if ('<' in number.trimEnd('<') || !passes(number, second[9])) continue
            val fixedSecond = second.substring(0, 13) + birthDate + second.substring(19, 21) + expiryDate + second.substring(27)
            return "$first\n$fixedSecond"
        }
        return null
    }

    // Line 1: document number at 5-13 with its check digit at 14. Line 2: birth date at 0-5 with
    // its check digit at 6, expiry date at 8-13 with 14. Line 3 holds the names.
    private fun parseTD1(lines: List<String>): String? {
        for (i in 1 until lines.size - 1) {
            val (first, second, third) = Triple(lines[i - 1], lines[i], lines[i + 1])
            if (listOf(first, second, third).any { it.length != TD1_LINE_LENGTH }) continue
            if (first[0] !in "ACIX" || !hasValidDocumentNumber(first)) continue
            val birthDate = date(second.substring(0, 6), second[6], unknownParts = true) ?: continue
            val expiryDate = date(second.substring(8, 14), second[14]) ?: continue
            val fixedSecond = birthDate + second.substring(6, 8) + expiryDate + second.substring(14)
            return "$first\n$fixedSecond\n$third"
        }
        return null
    }

    private fun hasValidDocumentNumber(line: String): Boolean {
        val number = line.substring(5, 14)
        if (line[14] != '<') return passes(number, line[14])
        // A number longer than 9 characters goes on in the optional data, followed by its check
        // digit. The check digit covers the whole number (ICAO 9303 part 5).
        val rest = line.substring(15).substringBefore('<')
        return rest.length >= 2 && passes(number + rest.dropLast(1), rest.last())
    }

    /** The date with digit-shaped letters fixed, or null when it is not 6 digits that pass the check */
    private fun date(raw: String, checkDigit: Char, unknownParts: Boolean = false): String? {
        val fixed = raw.map { DIGIT_SHAPES[it] ?: it }.joinToString("")
        val isDate = fixed.chunked(2).all { part -> part.all(Char::isDigit) || (unknownParts && part == "<<") }
        return fixed.takeIf { isDate && passes(it, checkDigit) }
    }

    fun passesCompositeCheck(mrz: String): Boolean {
        val lines = mrz.split("\n")
        return if (lines.size == 2) {
            val data = lines[1]
            passes(data.substring(0, 10) + data.substring(13, 20) + data.substring(21, 43), data[43])
        } else {
            val (number, dates) = lines
            passes(number.substring(5) + dates.substring(0, 7) + dates.substring(8, 15) + dates.substring(18, 29), dates[29])
        }
    }

    internal fun withoutNames(mrz: String): String {
        val lines = mrz.split("\n")
        return if (lines.size == 2) lines[1] else lines.take(2).joinToString("\n")
    }

    private fun passes(field: String, checkDigit: Char) =
        checkDigit in '0'..'9' && checkDigitOf(field) == checkDigit - '0'

    /** ICAO 9303 check digit: character values weighted 7, 3, 1 in turn, sum modulo 10 */
    fun checkDigitOf(field: String): Int {
        val weights = intArrayOf(7, 3, 1)
        return field.withIndex().sumOf { (i, char) -> valueOf(char) * weights[i % 3] } % 10
    }

    private fun valueOf(char: Char) = when (char) {
        in '0'..'9' -> char - '0'
        in 'A'..'Z' -> char - 'A' + 10
        else -> 0
    }

    /** True when the line could be an MRZ line with dates at these positions, even if misread */
    internal fun hasDates(line: String, birthDateAt: Int, expiryDateAt: Int) =
        looksLikeDate(line.substring(birthDateAt, birthDateAt + 6), unknownParts = true) &&
            looksLikeDate(line.substring(expiryDateAt, expiryDateAt + 6))

    private fun looksLikeDate(raw: String, unknownParts: Boolean = false): Boolean {
        val (year, month, day) = raw.map { DIGIT_SHAPES[it] ?: it }.joinToString("").chunked(2)
        fun inRange(part: String, range: IntRange) =
            (unknownParts && part == "<<") || (part.all(Char::isDigit) && part.toInt() in range)
        return inRange(year, 0..99) && inRange(month, 1..12) && inRange(day, 1..31)
    }
}

/**
 * When no single frame passes (often in poor light), takes the most common character at each place
 * over the last reads of each line. The voted lines must pass the same checks.
 */
class MRZConsensus {
    private val td3Names = mutableListOf<String>()
    private val td3Data = mutableListOf<String>()
    private val td1Number = mutableListOf<String>()
    private val td1Dates = mutableListOf<String>()
    private val td1Names = mutableListOf<String>()

    /** How many reads of the line with the dates the vote has, to show progress */
    val dateLineReads: Int get() = maxOf(td3Data.size, td1Dates.size)

    private var unconfirmed: String? = null

    fun reset() {
        listOf(td3Names, td3Data, td1Number, td1Dates, td1Names).forEach { it.clear() }
        unconfirmed = null
    }

    /** Adds the lines of one frame, top to bottom. Returns the MRZ once the vote passes the checks. */
    fun offer(lines: List<String>): String? {
        val mrz = MRZParser.parse(lines) ?: addAndVote(lines) ?: return null
        if (MRZParser.passesCompositeCheck(mrz)) return mrz
        val data = MRZParser.withoutNames(mrz)
        if (data == unconfirmed) return mrz
        unconfirmed = data
        return null
    }

    private fun addAndVote(lines: List<String>): String? {
        // The line with the dates is found by its shape; the other lines by their place next to it
        val cleaned = lines.mapNotNull(MRZParser::clean)
        for ((i, line) in cleaned.withIndex()) {
            val above = cleaned.getOrNull(i - 1)
            val below = cleaned.getOrNull(i + 1)
            if (line.length == MRZParser.TD3_LINE_LENGTH && MRZParser.hasDates(line, 13, 21)) {
                add(td3Data, line)
                if (above?.length == MRZParser.TD3_LINE_LENGTH) add(td3Names, above)
            } else if (line.length == MRZParser.TD1_LINE_LENGTH && MRZParser.hasDates(line, 0, 8)) {
                add(td1Dates, line)
                if (above?.length == MRZParser.TD1_LINE_LENGTH) add(td1Number, above)
                if (below?.length == MRZParser.TD1_LINE_LENGTH) add(td1Names, below)
            }
        }
        return voteAndParse(td3Names, td3Data) ?: voteAndParse(td1Number, td1Dates, td1Names)
    }

    private fun add(reads: MutableList<String>, line: String) {
        reads.add(line)
        if (reads.size > MAX_READS) reads.removeAt(0)
    }

    private fun voteAndParse(vararg lineReads: List<String>): String? {
        val lines = lineReads.map { vote(it) ?: return null }
        return MRZParser.parse(lines)
    }

    private fun vote(reads: List<String>): String? {
        if (reads.size < MIN_READS) return null
        return String(CharArray(reads[0].length) { i -> reads.groupingBy { it[i] }.eachCount().maxBy { it.value }.key })
    }

    companion object {
        const val MIN_READS = 3
        private const val MAX_READS = 12
    }
}
