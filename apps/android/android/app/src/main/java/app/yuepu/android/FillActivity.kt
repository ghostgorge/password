package app.yuepu.android

import android.app.AlertDialog
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.service.autofill.Dataset
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.autofill.AutofillId
import android.view.autofill.AutofillManager
import android.view.autofill.AutofillValue
import android.widget.BaseAdapter
import android.widget.EditText
import android.widget.ListView
import android.widget.RemoteViews
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity

/** 验证指纹 → 解密副本 → 选账号 → 把值交还给系统填充。 */
class FillActivity : AppCompatActivity() {
    private val domain by lazy { intent.getStringExtra(DOMAIN) }
    private val pkg by lazy { intent.getStringExtra(PACKAGE).orEmpty() }
    private var asked = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        setResult(RESULT_CANCELED)
    }

    override fun onResume() {
        super.onResume()
        if (asked) return
        asked = true
        val cipher = try { SecureStore.fillDecryptCipher(this) } catch (_: Exception) { null }
            ?: return quit("指纹有变动，请打开钥谱重新开启自动填充")
        Biometric.ask(this, "用钥谱填充", cipher, { show(parseEntries(SecureStore.loadFill(this, it))) }, { quit(null) })
    }

    private fun quit(msg: String?) {
        if (msg != null) Toast.makeText(this, msg, Toast.LENGTH_LONG).show()
        finish()
    }

    private fun appName(): String = try {
        packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString()
    } catch (_: Exception) { pkg }

    private fun show(all: List<Entry>) {
        val linked = AppLinks.get(this, pkg)
        val host = domain
        val isMatch = { e: Entry -> if (host != null) matchesDomain(e, host) else e.id in linked }
        val sorted = all.sortedWith(compareByDescending<Entry> { isMatch(it) }.thenBy { it.title })
        if (sorted.isEmpty()) return quit("没有可以填充的账号")

        setContentView(R.layout.activity_fill)
        findViewById<TextView>(R.id.where).text = "填到：${host ?: appName()}"
        val list = findViewById<ListView>(R.id.list)
        val adapter = Rows(sorted, isMatch)
        list.adapter = adapter
        list.setOnItemClickListener { _, _, i, _ -> choose(adapter.shown[i], isMatch(adapter.shown[i])) }
        findViewById<EditText>(R.id.search).addTextChangedListener(object : TextWatcher {
            override fun afterTextChanged(s: Editable) = adapter.filter(s.toString())
            override fun beforeTextChanged(s: CharSequence, a: Int, b: Int, c: Int) = Unit
            override fun onTextChanged(s: CharSequence, a: Int, b: Int, c: Int) = Unit
        })
    }

    private fun choose(e: Entry, matched: Boolean) {
        if (matched) return fill(e)
        val where = domain ?: appName()
        AlertDialog.Builder(this)
            .setTitle("确认是同一家吗？")
            .setMessage(
                if (domain != null) "“${e.title}”没有登记过 $where 这个网址。如果是仿冒页面，填进去密码就泄露了。"
                else "“${e.title}”还没有用在“$where”（$pkg）里过。确认后会记住，下次直接列在最前。"
            )
            .setPositiveButton("确认填充") { _, _ ->
                if (domain == null) AppLinks.add(this, pkg, e.id)
                fill(e)
            }
            .setNegativeButton("取消", null)
            .show()
    }

    @Suppress("DEPRECATION")
    private fun id(name: String): AutofillId? =
        if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(name, AutofillId::class.java) else intent.getParcelableExtra(name)

    private fun fill(e: Entry) {
        val view = RemoteViews(packageName, R.layout.autofill_row)
        @Suppress("DEPRECATION")
        val data = Dataset.Builder(view).apply {
            id(USERNAME)?.let { setValue(it, AutofillValue.forText(e.username)) }
            id(PASSWORD)?.let { setValue(it, AutofillValue.forText(e.password)) }
        }.build()
        if (e.missing > 0) Toast.makeText(this, "密码还差最后 ${e.missing} 位，请自己补上", Toast.LENGTH_LONG).show()
        setResult(RESULT_OK, Intent().putExtra(AutofillManager.EXTRA_AUTHENTICATION_RESULT, data))
        finish()
    }

    private inner class Rows(val all: List<Entry>, val isMatch: (Entry) -> Boolean) : BaseAdapter() {
        var shown = all
        fun filter(q: String) {
            shown = all.filter { q.isBlank() || it.title.contains(q.trim(), true) || it.username.contains(q.trim(), true) }
            notifyDataSetChanged()
        }
        override fun getCount() = shown.size
        override fun getItem(i: Int) = shown[i]
        override fun getItemId(i: Int) = i.toLong()
        override fun getView(i: Int, old: View?, parent: ViewGroup): View {
            val v = old ?: layoutInflater.inflate(android.R.layout.simple_list_item_2, parent, false)
            v.findViewById<TextView>(android.R.id.text1).text = shown[i].title
            v.findViewById<TextView>(android.R.id.text2).text = listOfNotNull(shown[i].username.ifBlank { null }, if (isMatch(shown[i])) "匹配" else null).joinToString(" · ")
            return v
        }
    }

    companion object {
        const val USERNAME = "u"
        const val PASSWORD = "p"
        const val DOMAIN = "d"
        const val PACKAGE = "k"
    }
}
