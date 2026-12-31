package app.yuepu.android

import android.app.assist.AssistStructure
import android.app.assist.AssistStructure.ViewNode
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.text.InputType
import android.view.View
import android.view.autofill.AutofillId
import org.json.JSONArray
import java.security.MessageDigest

data class Entry(val id: String, val title: String, val username: String, val password: String, val domains: List<String>, val missing: Int)

fun parseEntries(json: String): List<Entry> {
    val a = JSONArray(json)
    return List(a.length()) { i ->
        val o = a.getJSONObject(i)
        val d = o.getJSONArray("domains")
        Entry(o.getString("id"), o.getString("title"), o.getString("username"), o.getString("password"), List(d.length()) { d.getString(it) }, o.optInt("missing"))
    }
}

/** 从屏幕结构里找出用户名和密码框。 */
class Form(structure: AssistStructure) {
    var username: AutofillId? = null
    var password: AutofillId? = null
    val pkg: String = structure.activityComponent.packageName

    /**
     * 密码框自己所在的网页域名，不是整页的域名：页面里可能嵌着第三方框架，不能把主站的密码填进去。
     * 只在来源是已知浏览器时才可信，其他应用可以随意伪造。
     */
    var domain: String? = null
        private set
    private var userDomain: String? = null
    private var lastText: AutofillId? = null
    private var lastTextDomain: String? = null

    init {
        for (i in 0 until structure.windowNodeCount) walk(structure.getWindowNodeAt(i).rootViewNode, null)
        if (username == null) { username = lastText; userDomain = lastTextDomain }
        // 用户名框和密码框不在同一个网站里，就只填密码
        if (userDomain != domain) username = null
        if (pkg !in BROWSERS) domain = null
    }

    private fun walk(n: ViewNode, inherited: String?) {
        val here = n.webDomain?.takeIf { it.isNotBlank() }?.lowercase() ?: inherited
        val id = n.autofillId
        if (id != null && n.visibility == View.VISIBLE && n.isEnabled && n.autofillType == View.AUTOFILL_TYPE_TEXT) {
            when (kind(n)) {
                Kind.PASSWORD -> if (password == null) { password = id; domain = here }
                Kind.USERNAME -> if (username == null) { username = id; userDomain = here }
                Kind.TEXT -> if (password == null) { lastText = id; lastTextDomain = here }
                Kind.OTHER -> Unit
            }
        }
        for (i in 0 until n.childCount) walk(n.getChildAt(i), here)
    }

    private enum class Kind { USERNAME, PASSWORD, TEXT, OTHER }

    private fun kind(n: ViewNode): Kind {
        val hints = n.autofillHints?.map { it.lowercase() }.orEmpty()
        val attrs = n.htmlInfo?.attributes?.associate { (it.first ?: "").lowercase() to (it.second ?: "").lowercase() }.orEmpty()
        val auto = attrs["autocomplete"].orEmpty()
        if ("new-password" in auto || "one-time-code" in auto || hints.any { "newpassword" in it || "otp" in it }) return Kind.OTHER
        if (hints.any { "password" in it } || attrs["type"] == "password" || "current-password" in auto) return Kind.PASSWORD
        if (hints.any { "username" in it || "email" in it || "phone" in it } || "username" in auto) return Kind.USERNAME
        if (attrs.isNotEmpty() && attrs["type"] !in setOf(null, "", "text", "email", "tel")) return Kind.OTHER

        val type = n.inputType
        val cls = type and InputType.TYPE_MASK_CLASS
        val v = type and InputType.TYPE_MASK_VARIATION
        val isPw = (cls == InputType.TYPE_CLASS_TEXT && v in setOf(InputType.TYPE_TEXT_VARIATION_PASSWORD, InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD, InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD)) ||
            (cls == InputType.TYPE_CLASS_NUMBER && v == InputType.TYPE_NUMBER_VARIATION_PASSWORD)
        if (isPw) return Kind.PASSWORD

        val words = listOf(n.idEntry, n.hint, attrs["name"], attrs["id"], attrs["placeholder"]).joinToString(" ") { it.orEmpty().lowercase() }
        if (USER_WORDS.any { it in words }) return Kind.USERNAME
        val isEdit = n.className?.contains("EditText") == true || n.htmlInfo?.tag.equals("input", true)
        return if (isEdit) Kind.TEXT else Kind.OTHER
    }

    companion object {
        private val USER_WORDS = listOf("username", "user_name", "login", "account", "email", "phone", "mobile", "用户名", "账号", "帐号", "手机号", "邮箱")
        val BROWSERS = setOf(
            "com.android.chrome", "com.chrome.beta", "org.chromium.chrome", "com.microsoft.emmx", "org.mozilla.firefox", "org.mozilla.fenix",
            "com.sec.android.app.sbrowser", "com.android.browser", "com.huawei.browser", "com.hihonor.browser", "com.heytap.browser", "com.vivo.browser",
            "com.UCMobile", "com.tencent.mtt", "com.quark.browser", "com.opera.browser", "com.brave.browser", "com.duckduckgo.mobile.android", "mark.via", "com.mmbox.xbrowser",
        )
    }
}

fun matchesDomain(e: Entry, host: String) = e.domains.any { host == it || host.endsWith(".$it") }

/** 主人手动选过“这个应用用哪个账号”之后记下来。连同签名一起记，换了签名的仿冒应用不算数。 */
object AppLinks {
    private fun prefs(c: Context) = c.getSharedPreferences("app-links", Context.MODE_PRIVATE)

    private fun key(c: Context, pkg: String): String? = try {
        val signers = if (Build.VERSION.SDK_INT >= 28) {
            c.packageManager.getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES).signingInfo?.apkContentsSigners
        } else {
            @Suppress("DEPRECATION")
            c.packageManager.getPackageInfo(pkg, PackageManager.GET_SIGNATURES).signatures
        }
        signers?.map { s -> MessageDigest.getInstance("SHA-256").digest(s.toByteArray()).joinToString("") { "%02x".format(it) } }
            ?.sorted()?.joinToString(",")?.let { "$pkg|$it" }
    } catch (_: PackageManager.NameNotFoundException) {
        null
    }

    fun get(c: Context, pkg: String): Set<String> = key(c, pkg)?.let { prefs(c).getStringSet(it, null) }.orEmpty()
    fun add(c: Context, pkg: String, id: String) {
        val k = key(c, pkg) ?: return
        prefs(c).edit().putStringSet(k, get(c, pkg) + id).apply()
    }
    fun clear(c: Context) = prefs(c).edit().clear().apply()
}
