package app.yuepu.android

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MatchTest {
    private val e = Entry("1", "淘宝", "u", "p", listOf("taobao.com"), 0)

    @Test
    fun onlySameSiteMatches() {
        assertTrue(matchesDomain(e, "taobao.com"))
        assertTrue(matchesDomain(e, "login.taobao.com"))
        assertFalse(matchesDomain(e, "faketaobao.com"))
        assertFalse(matchesDomain(e, "taobao.com.evil.net"))
        assertFalse(matchesDomain(e.copy(domains = emptyList()), "taobao.com"))
    }
}
