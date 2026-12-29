plugins {
    `kotlin-dsl`
}

dependencies {
    testImplementation(libs.junit)
    implementation(libs.aboutlibraries.gradle)
    implementation(libs.android.gradle)
    // AGP's built-in Kotlin compiles with this version.
    implementation(libs.kotlin.gradle)
    implementation(libs.kotlin.serialization)
}
