package app.zkpassport.zkpassport.mrzscan

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

// Specimen MRZs from ICAO 9303
private const val PASSPORT_1 = "P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<"
private const val PASSPORT_2 = "L898902C36UTO7408122F1204159ZE184226B<<<<<10"
private const val ID_CARD_1 = "I<UTOD231458907<<<<<<<<<<<<<<<"
private const val ID_CARD_2 = "7408122F1204159UTO<<<<<<<<<<<6"
private const val ID_CARD_3 = "ERIKSSON<<ANNA<MARIA<<<<<<<<<<"
private const val ID_CARD_1_LONG_NUMBER = "I<UTOD23145890<7349<<<<<<<<<<<"

private fun String.withCharAt(index: Int, char: Char) = substring(0, index) + char + substring(index + 1)

class MRZParserTest {
    @Test
    fun readsPassport() {
        assertEquals("$PASSPORT_1\n$PASSPORT_2", MRZParser.parse(listOf(PASSPORT_1, PASSPORT_2)))
    }

    @Test
    fun readsPassportBetweenOtherText() {
        val lines = listOf("PASSPORT", "Surname / Nom", PASSPORT_1, PASSPORT_2, "1234")
        assertEquals("$PASSPORT_1\n$PASSPORT_2", MRZParser.parse(lines))
    }

    @Test
    fun readsIdCard() {
        assertEquals(
            "$ID_CARD_1\n$ID_CARD_2\n$ID_CARD_3",
            MRZParser.parse(listOf(ID_CARD_1, ID_CARD_2, ID_CARD_3)),
        )
    }

    @Test
    fun readsIdCardWithLongDocumentNumber() {
        assertEquals(
            "$ID_CARD_1_LONG_NUMBER\n$ID_CARD_2\n$ID_CARD_3",
            MRZParser.parse(listOf(ID_CARD_1_LONG_NUMBER, ID_CARD_2, ID_CARD_3)),
        )
        assertNull(MRZParser.parse(listOf(ID_CARD_1_LONG_NUMBER.withCharAt(18, '8'), ID_CARD_2, ID_CARD_3)))
    }

    @Test
    fun rejectsMisreadCharacters() {
        // A check digit, a document number character and an expiry date digit
        listOf(9 to '8', 7 to 'G', 22 to '7').forEach { (index, char) ->
            assertNull(MRZParser.parse(listOf(PASSPORT_1, PASSPORT_2.withCharAt(index, char))))
        }
    }

    @Test
    fun rejectsFillerInsidePassportNumber() {
        // K read as a filler: both give the same check digit
        val number = "C4K123456"
        val line2 = number + MRZParser.checkDigitOf(number) + PASSPORT_2.substring(10)
        assertEquals("$PASSPORT_1\n$line2", MRZParser.parse(listOf(PASSPORT_1, line2)))
        assertNull(MRZParser.parse(listOf(PASSPORT_1, line2.withCharAt(2, '<'))))
    }

    @Test
    fun fixesDigitShapedLetterInDate() {
        assertEquals("$PASSPORT_1\n$PASSPORT_2", MRZParser.parse(listOf(PASSPORT_1, PASSPORT_2.withCharAt(15, 'O'))))
    }

    @Test
    fun rejectsIncompleteMrz() {
        assertNull(MRZParser.parse(listOf(PASSPORT_1.dropLast(1), PASSPORT_2)))
        assertNull(MRZParser.parse(listOf(PASSPORT_1, "$PASSPORT_2<")))
        assertNull(MRZParser.parse(listOf(PASSPORT_2)))
        assertNull(MRZParser.parse(listOf(ID_CARD_1, ID_CARD_2)))
    }

    @Test
    fun votesAcrossFramesWhenNoFramePasses() {
        val consensus = MRZConsensus()
        val frames = listOf(2 to '3', 14 to '9', 22 to '7').map { (index, char) ->
            listOf(PASSPORT_1, PASSPORT_2.withCharAt(index, char))
        }
        frames.forEach { assertNull(MRZParser.parse(it)) }

        assertNull(consensus.offer(frames[0]))
        assertNull(consensus.offer(frames[1]))
        assertEquals("$PASSPORT_1\n$PASSPORT_2", consensus.offer(frames[2]))
    }

    @Test
    fun readsUnknownBirthDayOrMonth() {
        listOf("7408<<", "74<<<<", "<<<<<<").forEach { birthDate ->
            val line2 = PASSPORT_2.substring(0, 13) + birthDate + MRZParser.checkDigitOf(birthDate) + PASSPORT_2.substring(20)
            assertEquals("$PASSPORT_1\n$line2", MRZParser.parse(listOf(PASSPORT_1, line2)))
        }
    }

    @Test
    fun rejectsMisreadThatPassesItsOwnCheckDigit() {
        val misread = PASSPORT_2.substring(0, 13) + "840815" + PASSPORT_2.substring(19)
        assertEquals("$PASSPORT_1\n$misread", MRZParser.parse(listOf(PASSPORT_1, misread)))

        val consensus = MRZConsensus()
        assertNull(consensus.offer(listOf(PASSPORT_1, misread)))
        assertEquals("$PASSPORT_1\n$PASSPORT_2", consensus.offer(listOf(PASSPORT_1, PASSPORT_2)))
    }

    @Test
    fun acceptsWrongCompositeCheckDigitOnSecondEqualRead() {
        val wrongComposite = PASSPORT_2.withCharAt(43, '7')
        val consensus = MRZConsensus()
        assertNull(consensus.offer(listOf(PASSPORT_1, wrongComposite)))
        val otherNames = PASSPORT_1.withCharAt(20, 'K')
        assertEquals("$otherNames\n$wrongComposite", consensus.offer(listOf(otherNames, wrongComposite)))
    }
}
