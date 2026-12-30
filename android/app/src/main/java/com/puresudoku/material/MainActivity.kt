package com.puresudoku.material

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import java.io.ByteArrayInputStream
import java.lang.ref.WeakReference

/** Offline, permission-free wrapper for Pure Sudoku. The WebView never loads the network. */
class MainActivity : Activity() {

    private lateinit var root: FrameLayout
    private lateinit var webView: WebView
    private var backCallback: OnBackInvokedCallback? = null
    private var backCallbackRegistered = false

    companion object {
        private const val PREFS_NAME = "pure_sudoku_prefs"
        private const val KEY_THEME = "theme"
        private const val ASSET_HOST = "appassets.androidplatform.net"
        private const val ASSET_PREFIX = "/assets/"
        private const val ENTRY_URL = "https://$ASSET_HOST${ASSET_PREFIX}index.html"
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val initialTheme = resolveInitialTheme()
        val initialBg = themeBackgroundColor(initialTheme)

        root = FrameLayout(this).apply {
            setBackgroundColor(initialBg)
        }
        webView = createConfiguredWebView(initialBg)
        root.addView(webView, FrameLayout.LayoutParams(-1, -1))

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false)
            root.setOnApplyWindowInsetsListener { view, insets ->
                val safe = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
                WindowInsets.CONSUMED
            }
        } else {
            @Suppress("DEPRECATION")
            root.fitsSystemWindows = true
        }

        setContentView(root)
        applySystemBarTheme(initialTheme, persist = false)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            backCallback = OnBackInvokedCallback { handleBackFromAndroid() }
            setBackInterceptEnabled(false)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createConfiguredWebView(initialBg: Int): WebView {
        return WebView(this).apply {
            setBackgroundColor(initialBg)
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
            overScrollMode = View.OVER_SCROLL_NEVER

            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = false
                cacheMode = WebSettings.LOAD_NO_CACHE
                allowFileAccess = false
                allowContentAccess = false
                @Suppress("DEPRECATION")
                allowFileAccessFromFileURLs = false
                @Suppress("DEPRECATION")
                allowUniversalAccessFromFileURLs = false
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                blockNetworkImage = true
                blockNetworkLoads = true
                setSupportZoom(false)
                builtInZoomControls = false
                displayZoomControls = false
            }

            addJavascriptInterface(AndroidBridge(this@MainActivity, this), "AndroidBridge")

            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                    // Never permit WebView navigation outside our bundled offline application.
                    return true
                }

                override fun shouldInterceptRequest(
                    view: WebView?,
                    request: WebResourceRequest?
                ): WebResourceResponse {
                    val uri = request?.url
                    if (uri == null || uri.scheme != "https" || uri.host != ASSET_HOST) {
                        return forbiddenResponse()
                    }
                    val path = uri.path ?: return forbiddenResponse()
                    if (!path.startsWith(ASSET_PREFIX)) return forbiddenResponse()
                    val assetPath = path.removePrefix(ASSET_PREFIX).ifEmpty { "index.html" }
                    if (assetPath.contains("..")) return forbiddenResponse()

                    return try {
                        val stream = assets.open(assetPath)
                        val mime = mimeTypeFor(assetPath)
                        WebResourceResponse(mime, encodingFor(mime), stream)
                    } catch (_: Exception) {
                        WebResourceResponse(
                            "text/plain",
                            "UTF-8",
                            404,
                            "Not Found",
                            emptyMap(),
                            ByteArrayInputStream(ByteArray(0))
                        )
                    }
                }

                override fun onRenderProcessGone(
                    view: WebView?,
                    detail: RenderProcessGoneDetail?
                ): Boolean {
                    // Recover cleanly if the WebView renderer process is killed by the OS.
                    runOnUiThread {
                        if (isFinishing || isDestroyed) return@runOnUiThread
                        setBackInterceptEnabled(false)
                        val currentTheme = resolveInitialTheme()
                        val bg = themeBackgroundColor(currentTheme)
                        detachAndDestroyWebView()
                        webView = createConfiguredWebView(bg)
                        root.addView(webView, FrameLayout.LayoutParams(-1, -1))
                    }
                    return true
                }
            }
            loadUrl(ENTRY_URL)
        }
    }

    private fun forbiddenResponse(): WebResourceResponse {
        return WebResourceResponse(
            "text/plain",
            "UTF-8",
            403,
            "Forbidden",
            emptyMap(),
            ByteArrayInputStream(ByteArray(0))
        )
    }

    private fun mimeTypeFor(assetPath: String): String {
        return when {
            assetPath.endsWith(".html") -> "text/html"
            assetPath.endsWith(".js") || assetPath.endsWith(".mjs") -> "text/javascript"
            assetPath.endsWith(".css") -> "text/css"
            assetPath.endsWith(".svg") -> "image/svg+xml"
            assetPath.endsWith(".png") -> "image/png"
            assetPath.endsWith(".json") -> "application/json"
            assetPath.endsWith(".webmanifest") -> "application/manifest+json"
            else -> "application/octet-stream"
        }
    }

    private fun encodingFor(mime: String): String? {
        return if (mime.startsWith("text/") || mime.endsWith("+xml") || mime.endsWith("json") || mime.contains("javascript")) {
            "UTF-8"
        } else {
            null
        }
    }

    private fun resolveInitialTheme(): String {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val saved = prefs.getString(KEY_THEME, null)
        if (saved == "dark" || saved == "light") return saved
        val nightMask = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        return if (nightMask == Configuration.UI_MODE_NIGHT_YES) "dark" else "light"
    }

    private fun themeBackgroundColor(theme: String): Int {
        return if (theme == "dark") Color.parseColor("#10131A") else Color.parseColor("#F8F9FF")
    }

    internal fun setBackInterceptEnabled(enabled: Boolean) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        runOnUiThread {
            val cb = backCallback ?: return@runOnUiThread
            if (enabled && !backCallbackRegistered) {
                onBackInvokedDispatcher.registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                    cb
                )
                backCallbackRegistered = true
            } else if (!enabled && backCallbackRegistered) {
                onBackInvokedDispatcher.unregisterOnBackInvokedCallback(cb)
                backCallbackRegistered = false
            }
        }
    }

    private fun handleBackFromAndroid() {
        // Modal -> close, active puzzle -> pause, paused/game-over -> exit.
        webView.evaluateJavascript(
            "(window.PureSudokuBridge && window.PureSudokuBridge.handleBack ? window.PureSudokuBridge.handleBack() : (window.pureSudokuHandleBack ? window.pureSudokuHandleBack() : false))"
        ) { result ->
            if (result != "true") finish()
        }
    }

    @Deprecated("Android 13+ uses OnBackInvokedDispatcher when enabled")
    override fun onBackPressed() {
        // Invoked on Android < 13 or whenever OnBackInvokedDispatcher is not intercepting.
        handleBackFromAndroid()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (!prefs.contains(KEY_THEME)) {
            val nightMask = newConfig.uiMode and Configuration.UI_MODE_NIGHT_MASK
            val theme = if (nightMask == Configuration.UI_MODE_NIGHT_YES) "dark" else "light"
            applySystemBarTheme(theme, persist = false)
            webView.evaluateJavascript(
                "window.PureSudokuBridge && window.PureSudokuBridge.onSystemThemeChange('$theme')",
                null
            )
        }
    }

    internal fun applySystemBarTheme(theme: String, persist: Boolean = false) {
        val normalized = if (theme == "dark") "dark" else "light"
        if (persist) {
            getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_THEME, normalized)
                .apply()
        }

        runOnUiThread {
            val isDark = normalized == "dark"
            val bgColor = themeBackgroundColor(normalized)

            root.setBackgroundColor(bgColor)
            webView.setBackgroundColor(bgColor)
            window.decorView.setBackgroundColor(bgColor)

            @Suppress("DEPRECATION")
            window.statusBarColor = bgColor
            @Suppress("DEPRECATION")
            window.navigationBarColor = bgColor

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val appearance = if (isDark) 0 else (
                    WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                        WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
                    )
                window.insetsController?.setSystemBarsAppearance(
                    appearance,
                    WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                        WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
                )
            } else {
                @Suppress("DEPRECATION")
                var flags = window.decorView.systemUiVisibility
                flags = if (isDark) {
                    flags and View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR.inv()
                } else {
                    flags or View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    flags = if (isDark) {
                        flags and View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR.inv()
                    } else {
                        flags or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
                    }
                }
                @Suppress("DEPRECATION")
                window.decorView.systemUiVisibility = flags
            }
        }
    }

    internal fun launchShareSheet(text: String) {
        runOnUiThread {
            if (isFinishing || isDestroyed) return@runOnUiThread
            try {
                val sendIntent = Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_TEXT, text)
                }
                startActivity(Intent.createChooser(sendIntent, "Share Pure Sudoku result"))
            } catch (_: Exception) {
                // Ignore if no share target exists
            }
        }
    }

    class AndroidBridge(activity: MainActivity, hostView: View) {
        private val activityRef = WeakReference(activity)
        private val hostViewRef = WeakReference(hostView)

        @JavascriptInterface
        fun haptic(type: String) {
            val view = hostViewRef.get() ?: return
            view.post {
                val feedback = when (type) {
                    "error" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        HapticFeedbackConstants.REJECT
                    } else {
                        HapticFeedbackConstants.LONG_PRESS
                    }
                    "success" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        HapticFeedbackConstants.CONFIRM
                    } else {
                        HapticFeedbackConstants.LONG_PRESS
                    }
                    else -> HapticFeedbackConstants.CLOCK_TICK
                }
                view.performHapticFeedback(feedback)
            }
        }

        @JavascriptInterface
        fun setSystemBarTheme(theme: String) {
            activityRef.get()?.applySystemBarTheme(theme, persist = false)
        }

        @JavascriptInterface
        fun setSystemBarTheme(theme: String, persist: Boolean) {
            activityRef.get()?.applySystemBarTheme(theme, persist = persist)
        }

        @JavascriptInterface
        fun setBackInterceptEnabled(enabled: Boolean) {
            activityRef.get()?.setBackInterceptEnabled(enabled)
        }

        @JavascriptInterface
        fun shareText(text: String) {
            if (text.isNotBlank()) {
                activityRef.get()?.launchShareSheet(text)
            }
        }
    }

    override fun onPause() {
        // Flush JS pause & localStorage save before pausing WebView rendering.
        webView.evaluateJavascript(
            "if (window.PureSudokuBridge && window.PureSudokuBridge.onBackground) { window.PureSudokuBridge.onBackground(); } else if (window.pureSudokuOnBackground) { window.pureSudokuOnBackground(); }",
            null
        )
        webView.onPause()
        super.onPause()
    }

    override fun onStop() {
        webView.pauseTimers()
        super.onStop()
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
        webView.resumeTimers()
    }

    private fun detachAndDestroyWebView() {
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.removeJavascriptInterface("AndroidBridge")
        webView.stopLoading()
        webView.destroy()
    }

    override fun onDestroy() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && backCallbackRegistered) {
            backCallback?.let { onBackInvokedDispatcher.unregisterOnBackInvokedCallback(it) }
            backCallbackRegistered = false
        }
        detachAndDestroyWebView()
        super.onDestroy()
    }
}
