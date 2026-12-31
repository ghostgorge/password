package app.yuepu.android

import android.content.Context
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import javax.crypto.Cipher

object Biometric {
    fun status(c: Context): Int = BiometricManager.from(c).canAuthenticate(BIOMETRIC_STRONG)
    fun ready(c: Context) = status(c) == BiometricManager.BIOMETRIC_SUCCESS

    fun ask(a: FragmentActivity, title: String, cipher: Cipher, done: (Cipher) -> Unit, fail: (String) -> Unit) {
        val prompt = BiometricPrompt(a, ContextCompat.getMainExecutor(a), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                val c = result.cryptoObject?.cipher
                if (c == null) return fail("指纹验证没有完成")
                try {
                    done(c)
                } catch (e: Exception) {
                    fail("系统密钥无法使用，请用主密码解锁后重新开启")
                }
            }

            override fun onAuthenticationError(code: Int, msg: CharSequence) = fail(msg.toString())
        })
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(title)
            .setNegativeButtonText("取消")
            .setAllowedAuthenticators(BIOMETRIC_STRONG)
            .setConfirmationRequired(false)
            .build()
        prompt.authenticate(info, BiometricPrompt.CryptoObject(cipher))
    }
}
