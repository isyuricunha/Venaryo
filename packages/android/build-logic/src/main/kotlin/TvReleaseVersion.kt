/** Shared TV release numbering. Android's integer versionCode is monotonic in stable SemVer. */
fun tvReleaseVersionCode(version: String): Int {
    require(Regex("(0|[1-9][0-9]{0,2})\\.(0|[1-9][0-9]{0,2})\\.(0|[1-9][0-9]{0,4})").matches(version)) {
        "TV version must be an exact stable MAJOR.MINOR.PATCH"
    }
    val (major, minor, patch) = version.split(".").map(String::toLong)
    require(major <= 255L && minor <= 255L && patch <= 65_535L) { "TV version exceeds the shared release bounds" }
    val code = (major * 256L + minor) * 65_536L + patch + 1L
    require(code <= 2_100_000_000L) { "TV version exceeds Android's versionCode limit" }
    return code.toInt()
}
