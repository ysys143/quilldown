package com.quilldown.viewer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FileActionsTest {
    @Test fun keepsTheOldExtensionWhenNoneIsTyped() {
        assertEquals("report.hwp", FileActions.cleanName("old.hwp", "report"))
        assertEquals("보고서.pdf", FileActions.cleanName("a.pdf", " 보고서 "))
    }

    @Test fun keepsAnExtensionTheUserTyped() {
        assertEquals("notes.md", FileActions.cleanName("old.txt", "notes.md"))
        assertEquals("a.hwp", FileActions.cleanName("b.hwp", "a.hwp"))
    }

    @Test fun rejectsNamesThatCannotBeFileNames() {
        assertNull(FileActions.cleanName("a.pdf", ""))
        assertNull(FileActions.cleanName("a.pdf", "   "))
        assertNull(FileActions.cleanName("a.pdf", "x/y"))
        assertNull(FileActions.cleanName("a.pdf", "x:y"))
        assertNull(FileActions.cleanName("a.pdf", "x?"))
    }
}
