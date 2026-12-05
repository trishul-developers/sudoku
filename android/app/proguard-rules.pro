# Keep the JavascriptInterface bridge class and annotated methods under R8 full mode
-keep class com.puresudoku.material.MainActivity$AndroidBridge {
    @android.webkit.JavascriptInterface <methods>;
}
