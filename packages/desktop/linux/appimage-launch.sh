#!/bin/sh
# The AppImage runtime calls this before the bundled tools change PATH.
# Do not change global defaults or let a portable copy take links from another app.
set -u
root=$(CDPATH='' cd -P -- "$(dirname -- "$0")" && pwd) || exit 1
id=io.github.isyuricunha.venaryo.appimage-links.desktop
scheme=x-scheme-handler/aiostreams
marker=X-Venaryo-AppImage-Handler=1

# A durable desktop entry must not point at a path another user could replace
# after this copy is moved or removed. Keep temporary mounts out of launchers.
stable_image() {
    image=$(realpath -e -- "${APPIMAGE:-}") || return 1
    [ -f "$image" ] && [ -x "$image" ] || return 1
    case "$image" in
        /tmp/*|/var/tmp/*|/run/*|/dev/*|/proc/*|/sys/*|*[[:cntrl:]]*) return 1 ;;
    esac
    uid=$(id -u)
    home=$(realpath -e -- "$HOME") || return 1
    [ "$uid" != 0 ] || return 1
    check=$image
    while :; do
        owner=$(stat -c %u -- "$check") && mode=$(stat -c %a -- "$check") || return 1
        [ "$owner" = 0 ] || [ "$owner" = "$uid" ] || return 1
        # HOME already controls this user's launchers and default handlers.
        [ "$check" != "$home" ] || [ "$owner" != "$uid" ] || return 0
        [ $((0$mode & 0022)) -eq 0 ] || return 1
        [ "$check" != / ] || return 0
        check=$(dirname -- "$check")
    done
}

xdg_default() {
    timeout 2s xdg-mime query default "$scheme" 2>/dev/null
}

gio_default() {
    info=$(LC_ALL=C timeout 2s gio mime "$scheme" 2>/dev/null) || return 1
    printf '%s\n' "$info" | sed -n '1s/^Default application for .*: //p'
}

# Check both the desktop environment's mapping and GIO (used by GTK browsers).
# Fail closed on a query error instead of guessing that no other handler exists.
has_other_default() {
    default_id=$(xdg_default) || return 0
    case "$default_id" in ''|"$id") ;; *) return 0 ;; esac
    if command -v gio >/dev/null 2>&1; then
        gio_id=$(gio_default) || return 0
        case "$gio_id" in ''|"$id") ;; *) return 0 ;; esac
    fi
    return 1
}

register_links() (
    umask 077
    stable_image || exit 1
    command -v xdg-mime >/dev/null 2>&1 || exit 1
    if [ "$1" = auto ] && has_other_default; then exit 0; fi
    dir=${XDG_DATA_HOME:-"$HOME/.local/share"}/applications
    case "$dir" in /*) ;; *) exit 1 ;; esac
    mkdir -p -- "$dir" || exit 1
    entry=$dir/$id
    if [ -e "$entry" ] || [ -L "$entry" ]; then
        [ -f "$entry" ] && [ ! -L "$entry" ] && grep -Fxq "$marker" "$entry" || exit 1
    fi
    # Some desktop runtimes check the unexpanded Exec name before launching.
    # Use a stable private symlink so quotes, percent signs, Unicode and '=' in
    # a portable image name never enter a command. The URI is one %u argument.
    target=$dir/.venaryo-appimage-callback
    case "$target" in *'='*|*'%'*|*[[:cntrl:]]*) exit 1 ;; esac
    if [ -e "$target" ] || [ -L "$target" ]; then
        [ -L "$target" ] && [ -f "$entry" ] || exit 1
    fi
    tmp=$(mktemp -d -- "$dir/.venaryo-links-XXXXXX") || exit 1
    trap 'rm -f -- "$tmp/handler" "$tmp/entry"; rmdir -- "$tmp"' EXIT
    executable=$(printf '%s' "$target" | sed -e 's/[\\"$`]/\\&/g' -e 's/\\/\\\\/g' -e 's/%/%%/g')
    printf '%s\n' '[Desktop Entry]' 'Type=Application' 'Name=Venaryo (AppImage)' \
        'NoDisplay=true' 'Terminal=false' "Exec=\"$executable\" %u" "MimeType=$scheme;" "$marker" >"$tmp/entry" || exit 1
    if [ "$(readlink -- "$target")" != "$image" ]; then
        ln -s -- "$image" "$tmp/handler" && mv -fT -- "$tmp/handler" "$target" || exit 1
    fi
    if ! cmp -s -- "$tmp/entry" "$entry"; then
        mv -fT -- "$tmp/entry" "$entry" || exit 1
        if command -v update-desktop-database >/dev/null 2>&1; then
            timeout 2s update-desktop-database "$dir" >/dev/null 2>&1 || :
        fi
    fi
    # Indexing alone may be enough. On a minimal desktop there is no indexer;
    # associate our entry using the user's XDG settings, never a system file.
    if [ "$1" = auto ] && has_other_default; then exit 0; fi
    if command -v gio >/dev/null 2>&1; then
        current=$(gio_default) || exit 1
        [ "$current" = "$id" ] || timeout 2s gio mime "$scheme" "$id" >/dev/null || exit 1
    fi
    current=$(xdg_default) || exit 1
    if [ "$current" != "$id" ]; then
        [ "$1" != auto ] || [ -z "$current" ] || exit 0
        timeout 2s xdg-mime default "$id" "$scheme" || exit 1
    fi
    # A higher-priority desktop-specific preference can survive a successful
    # setter. Do not tell the user we own the scheme unless both views agree.
    [ "$(xdg_default)" = "$id" ] || exit 2
    if command -v gio >/dev/null 2>&1; then
        [ "$(gio_default)" = "$id" ] || exit 2
    fi
)

# An explicit user choice is the only path that may replace an existing app.
if [ "$#" = 1 ] && [ "$1" = --venaryo-register-links ]; then
    if register_links explicit; then
        printf '%s\n' 'Registered this Venaryo AppImage for aiostreams:// links.'
    else
        if [ "$?" = 2 ]; then
            printf '%s\n' 'The desktop still prefers another handler. Select Venaryo in the desktop settings, or use Quick Connect.' >&2
            exit 2
        fi
        printf '%s\n' 'Could not register links. Keep the AppImage in a private, permanent folder and install xdg-utils.' >&2
        exit 1
    fi
    exit 0
fi
if [ "$#" = 0 ] && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
    register_links auto || :
fi
exec "$root/usr/AppRun" "$@"
