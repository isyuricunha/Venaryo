import groovy.json.JsonSlurper

plugins {
    id("aiostreams.android.application")
}

/** Copies the standalone web build under `web/`, beside the assets libraries bring. */
abstract class BundleWebApp : DefaultTask() {
    @get:InputDirectory
    abstract val source: DirectoryProperty

    @get:OutputDirectory
    abstract val output: DirectoryProperty

    init {
        // The web build replaces the folder, which Gradle's file-system watching can miss.
        outputs.upToDateWhen { false }
    }

    @TaskAction
    fun bundle() {
        val target = output.get().asFile.resolve("web")
        output.get().asFile.deleteRecursively()
        source.get().asFile.copyRecursively(target)
    }
}

val bundleWebApp = tasks.register<BundleWebApp>("bundleWebApp") {
    source.set(rootDir.resolve("../web/dist-standalone"))
    output.set(layout.buildDirectory.dir("generated/webApp"))
}

val tvEdition = project.tvEdition()
val editionAbis = project.shippedAbis()
val linkScheme = if (tvEdition) "venaryo-tv" else "aiostreams"
val mobileVersion = providers.fileContents(rootProject.layout.projectDirectory.file("version.txt")).asText.map(String::trim)
val tvVersion = providers.fileContents(rootProject.layout.projectDirectory.file("../smart-tv/package.json")).asText.map { text ->
    val manifest = JsonSlurper().parseText(text) as Map<*, *>
    requireNotNull(manifest["version"] as? String) { "Missing shared TV version" }
}
val selectedVersion = providers.gradleProperty("aiostreams.version")
    .orElse(if (tvEdition) tvVersion else mobileVersion)
    .get()
val suppliedVersionCode = providers.gradleProperty("aiostreams.versionCode").map(String::toInt)
val selectedVersionCode = if (tvEdition) {
    val expected = tvReleaseVersionCode(selectedVersion)
    suppliedVersionCode.getOrElse(expected).also {
        require(it == expected) { "TV versionCode must match the shared stable version" }
    }
} else suppliedVersionCode.getOrElse(1)

android {
    namespace = "io.github.viren070.aiostreams"

    defaultConfig {
        applicationId = if (tvEdition) "io.github.isyuricunha.venaryo.tv" else "io.github.isyuricunha.venaryo"
        manifestPlaceholders["linkScheme"] = linkScheme
        manifestPlaceholders["appOrientation"] = if (tvEdition) "landscape" else "unspecified"
        manifestPlaceholders["appPictureInPicture"] = (!tvEdition).toString()
        buildConfigField("boolean", "TV_EDITION", tvEdition.toString())
        buildConfigField("String", "LINK_SCHEME", "\"$linkScheme\"")
        // Mobile keeps release-please's version.txt and its existing CI overrides.
        // TV is versioned with the independently published TV release group.
        versionName = selectedVersion
        versionCode = selectedVersionCode
        buildConfigField("String", "WEB_URL", "\"\"")
        val feed = providers.gradleProperty("aiostreams.updateFeed")
            .getOrElse("https://github.com/isyuricunha/Venaryo/releases/download")
        buildConfigField("String", "UPDATE_FEED", "\"$feed\"")
        resValue("string", "app_name", if (tvEdition) "Venaryo TV" else "Venaryo")
        val inspectable = providers.gradleProperty("aiostreams.inspectable").getOrElse("false")
        buildConfigField("boolean", "INSPECTABLE", inspectable)
    }

    // One APK per processor: libmpv for all of them would quadruple the download.
    splits {
        abi {
            isEnable = true
            reset()
            include(*editionAbis.toTypedArray())
            isUniversalApk = tvEdition
        }
    }

    // Some prebuilt AARs still carry x86 libraries. The TV universal APK
    // must contain only the two ARM architectures, not their unused binaries.
    if (tvEdition) {
        packaging.jniLibs.excludes += setOf("**/x86/**", "**/x86_64/**")
    }

    signingConfigs {
        create("release") {
            providers.environmentVariable("ANDROID_KEYSTORE").orNull?.let { keystore ->
                storeFile = file(keystore)
                storePassword = providers.environmentVariable("ANDROID_KEYSTORE_PASSWORD").get()
                keyAlias = providers.environmentVariable("ANDROID_KEY_ALIAS").get()
                keyPassword = providers.environmentVariable("ANDROID_KEY_PASSWORD").get()
            }
        }
    }

    buildTypes {
        debug {
            // Beside a released copy, which a differently signed build can't replace.
            applicationIdSuffix = ".debug"
            resValue("string", "app_name", if (tvEdition) "Venaryo TV Debug" else "Venaryo Debug")
            val webUrl = providers.gradleProperty("aiostreams.webUrl").getOrElse("")
            buildConfigField("String", "WEB_URL", "\"$webUrl\"")
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.getByName("release").takeIf { it.storeFile != null }
        }
    }

    buildFeatures {
        buildConfig = true
        resValues = true
    }
}

androidComponents {
    onVariants { variant ->
        variant.sources.assets?.addGeneratedSourceDirectory(bundleWebApp, BundleWebApp::output)
    }
}

dependencies {
    testImplementation(libs.junit)
    implementation(project(":bridge"))
    implementation(project(":logs"))
    implementation(project(":playback"))
    implementation(project(":mpv"))
    implementation(project(":exoplayer"))
    implementation(project(":downloads"))
    implementation(project(":natives"))
    implementation(libs.androidx.activity)
    implementation(libs.androidx.core)
    implementation(libs.androidx.media3.datasource)
    implementation(libs.androidx.media3.session)
    implementation(libs.androidx.tvprovider)
    implementation(libs.androidx.webkit)
    implementation(libs.okhttp)
}
