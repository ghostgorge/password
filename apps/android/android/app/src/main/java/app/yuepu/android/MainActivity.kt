package app.yuepu.android

import android.os.Bundle
import android.view.WindowManager
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(YuepuPlugin::class.java)
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // 禁止截屏和录屏，最近任务列表里也不显示内容
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val web = bridge?.webView
                if (web != null && web.canGoBack()) web.goBack() else moveTaskToBack(true)
            }
        })
    }
}
