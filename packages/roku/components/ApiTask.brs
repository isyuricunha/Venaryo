sub init()
    m.top.functionName = "runJob"
end sub

sub runJob()
    j = m.top.job
    r = { seq: j.seq, op: j.op, status: 0, value: invalid }
    if not validServer(j.base) or left(j.path, 1) <> "/" or left(j.path, 2) = "//"
        m.top.reply = r
        return
    end if
    http = CreateObject("roUrlTransfer")
    port = CreateObject("roMessagePort")
    http.setMessagePort(port)
    http.setCertificatesFile("common:/certs/ca-bundle.crt")
    http.enablePeerVerification(true)
    http.enableHostVerification(true)
    http.enableEncodings(true)
    http.setUrl(j.base + j.path)
    q = chr(34)
    auth = "MediaBrowser Client=" + q + "Venaryo Roku" + q + ", Device=" + q + "Roku" + q + ", DeviceId=" + q + j.device + q + ", Version=" + q + j.version + q
    if j.token <> "" then auth = auth + ", Token=" + q + j.token + q
    ' Only the selected API server receives Authorization. The native Video and Poster
    ' nodes never receive API headers, passwords or player authorization headers.
    http.addHeader("Authorization", auth)
    http.addHeader("Accept", "application/json")
    if j.method = "POST"
        http.addHeader("Content-Type", "application/json")
        submitted = http.asyncPostFromString(formatJson(j.body))
    else
        submitted = http.asyncGetToString()
    end if
    if submitted
        timeout = 12000
        if j.op = "playback" then timeout = 30000
        event = wait(timeout, port)
        if type(event) = "roUrlEvent"
            r.status = event.getResponseCode()
            if r.status >= 200 and r.status < 300 and r.status <> 204
                data = event.getString()
                if len(data) > 0 and len(data) <= 2097152 then r.value = parseJson(data)
            end if
        else
            http.asyncCancel()
        end if
    end if
    m.top.reply = r
end sub
