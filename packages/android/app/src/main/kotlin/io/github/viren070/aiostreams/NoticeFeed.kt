package io.github.viren070.aiostreams

internal sealed interface NoticeFeed<out T> {
    data object Reauthorize : NoticeFeed<Nothing>
    data object Withhold : NoticeFeed<Nothing>
    data object Retry : NoticeFeed<Nothing>
    data class Items<T>(val value: T) : NoticeFeed<T>
}

internal fun <T> noticeFeed(status: Int, read: () -> T): NoticeFeed<T> = when (status) {
    200 -> NoticeFeed.Items(read())
    401 -> NoticeFeed.Reauthorize
    // The server can suspend access temporarily (e.g. maintenance or a role
    // change). Withdraw visible alerts, but do not discard the user's opt-in.
    403 -> NoticeFeed.Withhold
    else -> NoticeFeed.Retry
}
