' Pure helpers shared by the Roku UI, background transfer and host tests.
function txt(x as dynamic) as string
    if type(x) = "String" or type(x) = "roString" then return x
    return ""
end function

function record(x as dynamic) as boolean
    return type(x) = "roAssociativeArray"
end function

function arrayOf(x as dynamic) as boolean
    return type(x) = "roArray"
end function

function validServer(s as string) as boolean
    if len(s) > 512 or instr(1,s,"/../") > 0 or instr(1,s,"/./") > 0 or right(s,3) = "/.." or right(s,2) = "/." then return false
    re = CreateObject("roRegex", "^https://([A-Za-z0-9-]+\.)*[A-Za-z0-9-]+(:[0-9]{1,5})?(/[a-zA-Z0-9_~-][a-zA-Z0-9_~.-]*)*/?$", "")
    return re.isMatch(s)
end function

function safeId(x as dynamic) as string
    s = txt(x)
    if len(s) = 0 or len(s) > 128 then return ""
    if not CreateObject("roRegex", "^[A-Za-z0-9_-]+$", "").isMatch(s) then return ""
    return s
end function

function cleanServer(s as string) as string
    s = s.trim()
    if right(s, 1) = "/" then s = left(s, len(s) - 1)
    if validServer(s) then return s
    return ""
end function

' The linked source picker permits independent accounts. Keep all three
' Quick Connect operations on the same origin and preserve personal mounts.
function quickConnectTarget(base as string, info as dynamic) as string
    if not validServer(base) or not record(info) then return base
    if not record(info.aiostreams) then return base
    if not record(info.aiostreams.features) then return base
    if samplePosition(info.aiostreams.features.linkedSignIn) <= 0 then return base
    if info.aiostreams.personal = true then return base
    match = CreateObject("roRegex", "^(https://[^/]+/jellyfin)/u/[a-zA-Z0-9_-]+/?$", "i").match(base)
    if match.count() = 2 then return match[1]
    return base
end function

function validToken(x as dynamic) as boolean
    s = txt(x)
    return len(s) > 0 and len(s) <= 8192 and CreateObject("roRegex", "^[A-Za-z0-9_.~+/=-]+$", "").isMatch(s)
end function

function timeSeconds(ticks as dynamic) as double
    n = samplePosition(ticks)
    if n < 0 then return 0#
    return n / 10000000#
end function

function formatOf(src as object) as string
    c = lcase(txt(src.Container))
    url = lcase(txt(src.Path))
    q = instr(1,url,"?")
    if q > 0 then url = left(url,q-1)
    if c = "hls" or c = "m3u8" or right(url, 5) = ".m3u8" then return "hls"
    if c = "dash" or c = "mpd" or right(url, 4) = ".mpd" then return "dash"
    if c = "mkv" or c = "matroska" or right(url, 4) = ".mkv" then return "mkv"
    if c = "mp4" or c = "mov" or c = "m4v" or right(url, 4) = ".mp4" then return "mp4"
    ' The native Video node can autodetect other supported formats.
    return ""
end function

function isHttpMedia(s as string) as boolean
    if len(s) = 0 or len(s) > 16384 then return false
    if instr(1,s,chr(92)) > 0 or instr(1,s,chr(32)) > 0 or instr(1,s,chr(9)) > 0 or instr(1,s,chr(13)) > 0 or instr(1,s,chr(10)) > 0 then return false
    return CreateObject("roRegex", "^https?://([a-z0-9.-]+|\[[0-9a-f:]+\])(:[0-9]+)?([/?][^#]*)?$", "i").isMatch(s)
end function

function playableSources(value as dynamic, base as string, item as string, token as string) as object
    out = []
    if not record(value) or not validServer(base) or safeId(item) = "" or not validToken(token) then return out
    if not arrayOf(value.MediaSources) or txt(value.ErrorCode) <> "" then return out
    seenId = {}
    seenUrl = {}
    seenUrl.setModeCaseSensitive()
    for each entry in value.MediaSources
        if record(entry) and out.count() < 6
            id = safeId(entry.Id)
            viable = id <> "" and not seenId.doesExist(id)
            if txt(entry.Type) = "Placeholder" or entry.VenaryoRequiresMediation = true then viable = false
            if entry.SupportsDirectPlay = false then viable = false
            if record(entry.RequiredHttpHeaders)
                if entry.RequiredHttpHeaders.count() > 0 then viable = false
            end if
            if record(entry.aiostreams)
                if entry.aiostreams.ytId <> invalid or entry.aiostreams.torrent <> invalid then viable = false
            end if
            uri = txt(entry.Path)
            if not isHttpMedia(uri)
                uri = ""
                ' Direct-file clients use the normal first-party Jellyfin route with
                ' a query ticket. A redirected provider receives no viewer header.
                if lcase(txt(entry.Protocol)) = "file"
                    uri = base + "/Videos/" + item + "/stream?Static=true&MediaSourceId=" + id + "&ApiKey=" + token.encodeUriComponent()
                end if
            end if
            if needsBrowserGrant(base,uri) then viable = false
            if viable and uri <> "" and not seenUrl.doesExist(uri)
                out.push({ id: id, url: uri, format: formatOf(entry), live: (entry.IsInfiniteStream = true) })
                seenId[id] = true
                seenUrl[uri] = true
            end if
        end if
    end for
    return out
end function

' A native player does not expose proof that another cut has the selected audio
' track or the same timeline. Automatic VOD recovery is safe only at the start.
function recoveryAction(hasNext as boolean, position as double, isLive as boolean) as string
    if not hasNext then return "exhausted"
    if not isLive and position > 0 then return "ask"
    return "next"
end function

function samplePosition(value as dynamic) as double
    t = type(value)
    if t <> "Integer" and t <> "LongInteger" and t <> "Float" and t <> "Double" and t <> "roInt" and t <> "roDouble" and t <> "roFloat" and t <> "roLongInteger" then return -1#
    if value < 0 then return -1#
    return value + 0#
end function

function videoIdleTick(state as string, position as dynamic, previous as dynamic, idle as integer, live = false as boolean) as integer
    if state = "paused" then return 0
    currentSec = samplePosition(position)
    if state = "playing"
        if live or (currentSec >= 0 and currentSec <> samplePosition(previous)) then return 0
    end if
    return idle + 1
end function

function clockTime(seconds as double) as string
    total = int(seconds)
    if total < 0 then total = 0
    sec = total mod 60
    min = int(total / 60)
    return str(min).trim() + ":" + right("0" + str(sec).trim(),2)
end function

function needsBrowserGrant(base as string, uri as string) as boolean
    origin = CreateObject("roRegex","^(https://[^/]+)","i").match(base)
    if origin.count() < 2 then return false
    host = lcase(origin[1])
    if left(lcase(uri),len(host)+1) <> host + "/" then return false
    path = mid(uri,len(host)+1)
    ' Venaryo protects these first-party routes with a short-lived browser
    ' session. Do not try them anonymously or send an API token to a CDN.
    return CreateObject("roRegex","^/af/(master/[0-9a-f]{32}\.m3u8|r/[0-9a-f]{32}\.(m3u8|mp4|m4s))$", "").isMatch(path)
end function


' Session API timestamps are Unix milliseconds; display in the TV's timezone.
function lastUsedLabel(value as dynamic) as string
    epochMs = samplePosition(value)
    ' Keep dates in the 32-bit FromSeconds range supported by older Roku OS.
    if epochMs <= 0 or epochMs >= 2147483648000# then return "Último acesso não informado"
    dt = CreateObject("roDateTime")
    epochSec% = epochMs / 1000#
    dt.fromSeconds(epochSec%)
    dt.toLocalTime()
    day = sessionTwoDigits(dt.getDayOfMonth())
    month = sessionTwoDigits(dt.getMonth())
    year = dt.getYear().toStr()
    hours = sessionTwoDigits(dt.getHours())
    minutes = sessionTwoDigits(dt.getMinutes())
    return "Último acesso: " + day + "/" + month + "/" + year + " às " + hours + ":" + minutes
end function

function sessionTwoDigits(value as integer) as string
    if value < 10 then return "0" + value.toStr()
    return value.toStr()
end function
