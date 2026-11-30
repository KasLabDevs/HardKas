plugins {
    id("com.android.application")
}

android {
    namespace = "io.hardkas.wallet"
    compileSdk = 36

    defaultConfig {
        applicationId = "io.hardkas.wallet"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "1.0.0"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
}
