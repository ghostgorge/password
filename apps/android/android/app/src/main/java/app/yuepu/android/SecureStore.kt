package app.yuepu.android

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.PublicKey
import java.security.spec.MGF1ParameterSpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource
import javax.crypto.spec.SecretKeySpec

/**
 * 由系统密钥库（多数手机有独立安全芯片）保护的两份数据：
 *
 * 1. unlock.bin：指纹解锁用的保险库密钥。存和取都要验证指纹。
 * 2. autofill.bin：自动填充用的普通账号副本。写入用公钥，不打扰主人；读取要私钥，每次都验证指纹。
 *
 * 系统里新增或删除指纹后，两个密钥都会自动作废，需要用主密码重新开启。
 */
object SecureStore {
    private const val UNLOCK = "yuepu.unlock"
    private const val FILL = "yuepu.autofill"
    private const val AES = "AES/GCM/NoPadding"
    private const val RSA = "RSA/ECB/OAEPWithSHA-256AndMGF1Padding"
    private val oaep = OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA1, PSource.PSpecified.DEFAULT)

    private val store: KeyStore get() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private fun unlockFile(c: Context) = AtomicFile(File(c.noBackupFilesDir, "unlock.bin"))
    private fun fillFile(c: Context) = AtomicFile(File(c.noBackupFilesDir, "autofill.bin"))
    private fun b64(b: ByteArray) = Base64.encodeToString(b, Base64.NO_WRAP)
    private fun unb64(s: String) = Base64.decode(s, Base64.NO_WRAP)

    private fun KeyGenParameterSpec.Builder.everyUseNeedsBiometric() = apply {
        setUserAuthenticationRequired(true)
        setInvalidatedByBiometricEnrollment(true)
        if (Build.VERSION.SDK_INT >= 30) setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
    }

    private fun write(f: AtomicFile, json: JSONObject) {
        val out = f.startWrite()
        try {
            out.write(json.toString().toByteArray())
            f.finishWrite(out)
        } catch (e: Exception) {
            f.failWrite(out)
            throw e
        }
    }

    private fun read(f: AtomicFile): JSONObject? =
        if (f.baseFile.exists()) JSONObject(String(f.readFully())) else null

    // ---- 指纹解锁 ----

    fun hasUnlock(c: Context) = unlockFile(c).baseFile.exists()

    fun unlockEncryptCipher(): Cipher {
        store.deleteEntry(UNLOCK)
        val key: SecretKey = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(
                KeyGenParameterSpec.Builder(UNLOCK, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .everyUseNeedsBiometric()
                    .build()
            )
            generateKey()
        }
        return Cipher.getInstance(AES).apply { init(Cipher.ENCRYPT_MODE, key) }
    }

    fun saveUnlock(c: Context, cipher: Cipher, secret: String) =
        write(unlockFile(c), JSONObject().put("iv", b64(cipher.iv)).put("ct", b64(cipher.doFinal(secret.toByteArray()))))

    /** 返回 null 表示没有开启，或指纹有变动导致密钥已作废 */
    fun unlockDecryptCipher(c: Context): Cipher? {
        val json = read(unlockFile(c)) ?: return null
        val key = store.getKey(UNLOCK, null) as? SecretKey ?: return null
        return try {
            Cipher.getInstance(AES).apply { init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, unb64(json.getString("iv")))) }
        } catch (_: KeyPermanentlyInvalidatedException) {
            clearUnlock(c)
            null
        }
    }

    fun loadUnlock(c: Context, cipher: Cipher): String =
        String(cipher.doFinal(unb64(read(unlockFile(c))!!.getString("ct"))))

    fun clearUnlock(c: Context) {
        unlockFile(c).delete()
        store.deleteEntry(UNLOCK)
    }

    // ---- 自动填充副本 ----

    fun hasFill(c: Context) = fillFile(c).baseFile.exists()

    private fun fillPublicKey(): PublicKey {
        val existing = store.getCertificate(FILL)?.publicKey
        val pub = existing ?: KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA, "AndroidKeyStore").run {
            initialize(
                KeyGenParameterSpec.Builder(FILL, KeyProperties.PURPOSE_DECRYPT)
                    .setKeySize(3072)
                    .setDigests(KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_SHA1)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_RSA_OAEP)
                    .everyUseNeedsBiometric()
                    .build()
            )
            generateKeyPair().public
        }
        // 脱离密钥库的公钥副本，加密时才不会要求验证指纹
        return KeyFactory.getInstance(pub.algorithm).generatePublic(X509EncodedKeySpec(pub.encoded))
    }

    fun saveFill(c: Context, entries: String) {
        val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        val body = Cipher.getInstance(AES).apply { init(Cipher.ENCRYPT_MODE, key) }
        val ct = body.doFinal(entries.toByteArray())
        val wrapped = Cipher.getInstance(RSA).run {
            init(Cipher.ENCRYPT_MODE, fillPublicKey(), oaep)
            doFinal(key.encoded)
        }
        write(fillFile(c), JSONObject().put("k", b64(wrapped)).put("iv", b64(body.iv)).put("ct", b64(ct)))
    }

    fun fillDecryptCipher(c: Context): Cipher? {
        if (!hasFill(c)) return null
        val key = store.getKey(FILL, null) as? PrivateKey ?: return null
        return try {
            Cipher.getInstance(RSA).apply { init(Cipher.DECRYPT_MODE, key, oaep) }
        } catch (_: KeyPermanentlyInvalidatedException) {
            clearFill(c)
            null
        }
    }

    fun loadFill(c: Context, cipher: Cipher): String {
        val json = read(fillFile(c))!!
        val key = SecretKeySpec(cipher.doFinal(unb64(json.getString("k"))), "AES")
        return Cipher.getInstance(AES).run {
            init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, unb64(json.getString("iv"))))
            String(doFinal(unb64(json.getString("ct"))))
        }
    }

    fun clearFill(c: Context) {
        fillFile(c).delete()
        store.deleteEntry(FILL)
    }
}
