package com.evidencebasedvocabulary.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppOriginTest {
    @Test
    fun nativeFeaturesUseOnlyTheAppOrigin() {
        assertTrue(isAppPage("https://vocabfrombooks.com"))
        assertTrue(isAppPage("https://vocabfrombooks.com:443/lesson?book=test"))
        for (url in listOf(null, "about:blank", "https://evidencebasedvocabulary.com",
            "http://vocabfrombooks.com", "https://www.vocabfrombooks.com",
            "https://vocabfrombooks.com:8443", "https://vocabfrombooks.com.example.org")) {
            assertFalse(url, isAppPage(url))
        }
    }
}
