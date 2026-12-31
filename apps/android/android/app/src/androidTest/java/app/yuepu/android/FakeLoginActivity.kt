package app.yuepu.android

import android.app.Activity
import android.os.Bundle
import android.text.InputType
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.widget.EditText
import android.widget.LinearLayout

class FakeLoginActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val user = EditText(this).apply { hint = "account"; inputType = InputType.TYPE_CLASS_TEXT }
        // 用“可见密码”类型，测试才能从界面上读到填进去的内容
        val pass = EditText(this).apply { hint = "secret"; inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD }
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(40, 500, 40, 0)
            addView(user, LinearLayout.LayoutParams(MATCH_PARENT, 160))
            addView(pass, LinearLayout.LayoutParams(MATCH_PARENT, 160))
        })
    }
}
