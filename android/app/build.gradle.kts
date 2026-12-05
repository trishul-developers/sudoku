import groovy.json.JsonSlurper
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

@Suppress("UNCHECKED_CAST")
val pkgJson = JsonSlurper().parseText(rootProject.file("../package.json").readText()) as Map<String, Any>
val versionStr = (pkgJson["version"] as? String)
    ?: error("package.json must contain a string 'version'")
val appVersion = Regex("^(\\d+)\\.(\\d+)\\.(\\d+)$").matchEntire(versionStr)
    ?: error("package.json version must be MAJOR.MINOR.PATCH, got: $versionStr")
val major = appVersion.groupValues[1].toInt()
val minor = appVersion.groupValues[2].toInt()
val patch = appVersion.groupValues[3].toInt()
require(major <= 2000 && minor <= 999 && patch <= 999)
val appVersionCode = major * 1_000_000 + minor * 1_000 + patch
val appVersionName = "$major.$minor.$patch"

val signatureKeys = listOf(
    "ANDROID_KEYSTORE_PATH",
    "ANDROID_KEYSTORE_PASSWORD",
    "ANDROID_KEY_ALIAS",
    "ANDROID_KEY_PASSWORD"
)
val isSignedBuild = signatureKeys.all { !System.getenv(it).isNullOrBlank() }
val requireSigning = providers.gradleProperty("requireSigning").map { it.toBoolean() }.getOrElse(false)
if (requireSigning && !isSignedBuild) {
    error("Signed release build requested (-PrequireSigning=true), but signing environment variables are missing.")
}

val generatedWebAssetsDir = layout.buildDirectory.dir("generated/assets/web")

val syncWebAssets by tasks.registering(Sync::class) {
    from(rootProject.file("../www")) {
        exclude("sw.js", "manifest.webmanifest")
    }
    into(generatedWebAssetsDir)
}

android {
    namespace = "com.puresudoku.material"
    compileSdk = 36

    defaultConfig {
        // Preserve v0.1.0 identity so the new signed app upgrades the old installation.
        applicationId = "com.trishul.sudoku"
        minSdk = 24
        targetSdk = 36
        versionCode = appVersionCode
        versionName = appVersionName
    }

    sourceSets["main"].assets.srcDir(generatedWebAssetsDir)

    dependenciesInfo {
        includeInApk = false
        includeInBundle = false
    }

    signingConfigs {
        if (isSignedBuild) {
            create("release") {
                storeFile = file(System.getenv("ANDROID_KEYSTORE_PATH"))
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        getByName("release") {
            if (isSignedBuild) signingConfig = signingConfigs.getByName("release")
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
        getByName("debug") {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

tasks.named("preBuild") {
    dependsOn(syncWebAssets)
}
