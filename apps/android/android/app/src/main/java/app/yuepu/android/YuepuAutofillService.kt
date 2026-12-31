package app.yuepu.android

import android.app.PendingIntent
import android.content.Intent
import android.os.CancellationSignal
import android.service.autofill.AutofillService
import android.service.autofill.Dataset
import android.service.autofill.FillCallback
import android.service.autofill.FillRequest
import android.service.autofill.FillResponse
import android.service.autofill.SaveCallback
import android.service.autofill.SaveRequest
import android.widget.RemoteViews

/**
 * 这里拿不到任何账号信息：只提供一个“用钥谱填充”的入口，
 * 验证指纹、解密和选择账号都在 FillActivity 里完成。
 */
class YuepuAutofillService : AutofillService() {
    override fun onFillRequest(request: FillRequest, cancel: CancellationSignal, callback: FillCallback) {
        val form = Form(request.fillContexts.last().structure)
        val ids = listOfNotNull(form.username, form.password)
        if (form.password == null || form.pkg == packageName || !SecureStore.hasFill(this)) return callback.onSuccess(null)

        // 浏览器没说明是哪个网站时不填，否则“记住这个应用”会变成对所有网页都放行
        if (form.pkg in Form.BROWSERS && form.domain == null) return callback.onSuccess(null)

        val intent = Intent(this, FillActivity::class.java)
            .putExtra(FillActivity.USERNAME, form.username)
            .putExtra(FillActivity.PASSWORD, form.password)
            .putExtra(FillActivity.DOMAIN, form.domain)
            .putExtra(FillActivity.PACKAGE, form.pkg)
        // 自动填充框架要往里补数据，因此必须可变；目标是写死的本应用内部页面，不会被改投
        val pending = PendingIntent.getActivity(this, request.id, intent, PendingIntent.FLAG_CANCEL_CURRENT or if (android.os.Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
        val view = RemoteViews(packageName, R.layout.autofill_row)

        @Suppress("DEPRECATION")
        val dataset = Dataset.Builder(view).apply {
            ids.forEach { setValue(it, null) }
            setAuthentication(pending.intentSender)
        }.build()
        callback.onSuccess(FillResponse.Builder().addDataset(dataset).build())
    }

    override fun onSaveRequest(request: SaveRequest, callback: SaveCallback) = callback.onSuccess()
}
