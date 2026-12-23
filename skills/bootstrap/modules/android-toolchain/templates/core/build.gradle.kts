plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.android.lint)
    alias(libs.plugins.kover)
}

kotlin {
    jvmToolchain(21)
    explicitApi()
    compilerOptions {
        allWarningsAsErrors = true
    }
}

kover {
    currentProject {
        createVariant("tested") { add("jvm") }
        instrumentation { disabledForAll = !providers.gradleProperty("coverage").isPresent }
    }
}

dependencies {
    testImplementation(libs.kotlin.test)
}
