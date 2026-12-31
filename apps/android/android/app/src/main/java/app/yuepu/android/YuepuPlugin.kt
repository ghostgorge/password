package app.yuepu.android

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.Settings
import android.view.autofill.AutofillManager
import androidx.activity.result.ActivityResult
import androidx.biometric.BiometricManager
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin

/** 网页层与安卓系统能力之间的全部接口。JS 侧的类型见 apps/web/src/platform.ts。 */
@CapacitorPlugin(name = "Yuepu")
class YuepuPlugin : Plugin() {
    private val main = Handler(Looper.getMainLooper())

    private inline fun guard(call: PluginCall, fn: () -> Unit) = try {
        fn()
    } catch (e: Exception) {
        call.reject("系统拒绝了这个操作（${e.javaClass.simpleName}）")
    }

    @PluginMethod
    fun info(call: PluginCall) = call.resolve(JSObject().put("model", "${Build.BRAND} ${Build.MODEL}"))

    // ---- 指纹 ----

    @PluginMethod
    fun biometricStatus(call: PluginCall) {
        val s = Biometric.status(context)
        val none = s == BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE || s == BiometricManager.BIOMETRIC_ERROR_UNSUPPORTED
        call.resolve(JSObject().put("available", !none).put("enrolled", s == BiometricManager.BIOMETRIC_SUCCESS))
    }

    @PluginMethod
    fun biometricSave(call: PluginCall) = guard(call) {
        val key = call.getString("key") ?: return call.reject("缺少参数")
        val cipher = SecureStore.unlockEncryptCipher()
        activity.runOnUiThread {
            Biometric.ask(activity, "开启指纹解锁", cipher, { SecureStore.saveUnlock(context, it, key); call.resolve() }, { call.reject(it) })
        }
    }

    @PluginMethod
    fun biometricLoad(call: PluginCall) = guard(call) {
        val cipher = SecureStore.unlockDecryptCipher(context) ?: return call.reject("指纹有变动或尚未开启，请用主密码解锁")
        activity.runOnUiThread {
            Biometric.ask(activity, "解锁钥谱", cipher, { call.resolve(JSObject().put("key", SecureStore.loadUnlock(context, it))) }, { call.reject(it) })
        }
    }

    @PluginMethod
    fun biometricClear(call: PluginCall) = guard(call) { SecureStore.clearUnlock(context); call.resolve() }

    // ---- 自动填充 ----

    private val autofill: AutofillManager? get() = context.getSystemService(AutofillManager::class.java)

    @PluginMethod
    fun autofillStatus(call: PluginCall) = guard(call) {
        val m = autofill
        call.resolve(
            JSObject().put("supported", m?.isAutofillSupported == true)
                .put("active", m?.hasEnabledAutofillServices() == true)
                .put("ready", SecureStore.hasFill(context))
        )
    }

    @PluginMethod
    fun autofillOpenSettings(call: PluginCall) = guard(call) {
        val pkg = Uri.parse("package:${context.packageName}")
        val tries = listOf(Intent(Settings.ACTION_REQUEST_SET_AUTOFILL_SERVICE, pkg), Intent(Settings.ACTION_SETTINGS))
        for (i in tries) {
            try {
                activity.startActivity(i)
                return call.resolve()
            } catch (_: Exception) {
                // 部分国产系统去掉了这个入口，退到系统设置首页
            }
        }
        call.reject("请在系统设置里搜索“自动填充”，选择钥谱")
    }

    @PluginMethod
    fun autofillSync(call: PluginCall) = guard(call) {
        SecureStore.saveFill(context, call.getString("entries") ?: return call.reject("缺少参数"))
        call.resolve()
    }

    @PluginMethod
    fun autofillClear(call: PluginCall) = guard(call) {
        SecureStore.clearFill(context)
        AppLinks.clear(context)
        call.resolve()
    }

    // ---- 剪贴板、文件、打印 ----

    @PluginMethod
    fun copy(call: PluginCall) = guard(call) {
        val secret = call.getBoolean("secret", false) == true
        val clip = ClipData.newPlainText("", call.getString("text") ?: "")
        // 让系统不在屏幕上预览内容（安卓 13 起生效）
        if (secret) clip.description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        activity.runOnUiThread {
            cm.setPrimaryClip(clip)
            main.removeCallbacksAndMessages(null)
            if (secret) main.postDelayed({
                if (Build.VERSION.SDK_INT >= 28) cm.clearPrimaryClip() else cm.setPrimaryClip(ClipData.newPlainText("", ""))
            }, 30_000)
        }
        call.resolve()
    }

    @PluginMethod
    fun saveFile(call: PluginCall) = guard(call) {
        val i = Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(call.getString("mime") ?: "application/octet-stream")
            .putExtra(Intent.EXTRA_TITLE, call.getString("name") ?: "yuepu")
        startActivityForResult(call, i, "fileChosen")
    }

    @ActivityCallback
    fun fileChosen(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) return call.reject("没有保存")
        guard(call) {
            context.contentResolver.openOutputStream(uri, "wt")!!.use { it.write((call.getString("text") ?: "").toByteArray()) }
            call.resolve(JSObject().put("saved", true))
        }
    }

    @PluginMethod
    fun print(call: PluginCall) = activity.runOnUiThread {
        guard(call) {
            val name = call.getString("name") ?: "钥谱"
            val pm = activity.getSystemService(Context.PRINT_SERVICE) as PrintManager
            pm.print(name, bridge.webView.createPrintDocumentAdapter(name), PrintAttributes.Builder().build())
            call.resolve()
        }
    }
}
