' Native video keeps focus for remote trick play and the system audio/subtitle menu.
sub beginPlayback()
    if m.screen.kind <> "details" or m.token = "" or m.video <> invalid then return
    id = safeId(m.screen.item.Id)
    if id = "" then return
    showRows("Preparando reprodução",[actionRow("back","Cancelar")],"Procurando uma versão compatível com sua TV…")
    clearPlaybackContext()
    m.itemId = id
    m.playOwner = m.userId
    m.playBase = m.base
    m.bookmark = 0#
    if record(m.screen.item.UserData) then m.bookmark = timeSeconds(m.screen.item.UserData.PlaybackPositionTicks)
    callApi("playback","/Items/" + id + "/PlaybackInfo","POST",{UserId:m.userId,IsPlayback:true,SkipSubtitles:true})
end sub

sub playbackReady(value as dynamic)
    if not ownsPlayback() then return
    m.candidates = playableSources(value,m.base,m.itemId,m.token)
    if m.candidates.count() = 0
        failed("Nenhuma versão compatível foi oferecida para este título.","playback")
        return
    end if
    m.playSession = safeId(value.PlaySessionId)
    m.active = -1
    nextCandidate()
end sub

sub detachVideo()
    m.watchdog.control = "stop"
    if m.video = invalid then return
    v = m.video
    m.video = invalid
    v.unobserveField("state")
    v.control = "stop"
    m.top.removeChild(v)
end sub

sub nextCandidate()
    detachVideo()
    m.active++
    if m.active >= m.candidates.count()
        m.candidates = []
        failed("As versões compatíveis não abriram. Volte ou tente este título novamente.","playback")
        return
    end if
    item = m.candidates[m.active]
    m.started = false
    m.bufferTicks = 0
    m.lastPosition = -1
    v = CreateObject("roSGNode","Video")
    m.top.appendChild(v)
    m.video = v
    c = CreateObject("roSGNode","ContentNode")
    c.title = txt(m.screen.item.Name)
    c.url = item.url
    if item.format <> "" then c.streamFormat = item.format
    if item.live
        c.live = true
    else if m.bookmark > 0
        c.playStart = int(m.bookmark)
    end if
    v.content = c
    v.observeField("state","videoChanged")
    v.setFocus(true)
    m.watchdog.control = "start"
    v.control = "play"
end sub

sub videoChanged(e as object)
    if m.video = invalid then return
    if not e.getRoSGNode().isSameNode(m.video) then return
    state = e.getData()
    if state = "playing"
        m.bufferTicks = 0
        if not m.started
            m.started = true
            playEvent("/Sessions/Playing")
        end if
    else if state = "paused"
        m.bufferTicks = 0
        if m.started then playEvent("/Sessions/Playing/Progress")
    else if state = "error"
        recoverPlayback()
    else if state = "finished"
        closePlayback(true)
    else if state = "stopped" and m.started
        closePlayback(false)
    end if
end sub

sub tickVideo()
    if m.video = invalid then return
    state = m.video.state
    currentSec = samplePosition(m.video.position)
    isLive = m.candidates[m.active].live
    m.bufferTicks = videoIdleTick(state,currentSec,m.lastPosition,m.bufferTicks,isLive)
    if state = "playing" and currentSec >= 0 and currentSec <> m.lastPosition
        if currentSec > 0 and not isLive then m.bookmark = currentSec
        if m.started then playEvent("/Sessions/Playing/Progress")
    else if m.bufferTicks >= 2
        recoverPlayback()
        return
    end if
    if currentSec >= 0 then m.lastPosition = currentSec
end sub

sub recoverPlayback()
    if m.video = invalid then return
    if m.started then playEvent("/Sessions/Playing/Stopped")
    item = m.candidates[m.active]
    decision = recoveryAction(m.active + 1 < m.candidates.count(),m.bookmark,item.live)
    if item.live then m.bookmark = 0
    if decision = "ask"
        detachVideo()
        showRows("Outra versão disponível", [actionRow("confirmResume","Retomar em " + clockTime(m.bookmark)),actionRow("confirmStart","Começar a próxima do início"),actionRow("finishRecovery","Voltar ao título")],"O áudio ou o corte podem mudar. Seu ponto não foi alterado.")
    else
        nextCandidate()
    end if
end sub

sub playEvent(path as string)
    if m.video = invalid or m.active < 0 then return
    currentSec = samplePosition(m.video.position)
    item = m.candidates[m.active]
    if item.live
        currentSec = 0
    else if currentSec > 0
        m.bookmark = currentSec
    else
        ' Initial state callbacks commonly have zero even when Roku is resuming.
        currentSec = m.bookmark
    end if
    postEvent(path,{ItemId:m.itemId, MediaSourceId:item.id, PlaySessionId:m.playSession, PositionTicks:currentSec * 10000000#, IsPaused:(m.video.state = "paused"), PlayMethod:"DirectPlay"})
end sub

function ownsPlayback() as boolean
    if m.token = "" or m.playOwner <> m.userId or m.playBase <> m.base or m.itemId = "" then return false
    if m.screen.kind <> "details" or not record(m.screen.item) then return false
    return safeId(m.screen.item.Id) = m.itemId
end function

sub clearPlaybackContext()
    detachVideo()
    m.candidates = []
    m.bookmark = 0#
    m.itemId = ""
    m.playOwner = ""
    m.playBase = ""
    m.playSession = ""
    m.active = -1
    m.started = false
    m.bufferTicks = 0
    m.lastPosition = -1#
end sub

' Never carry queued progress or playback state across an account/server boundary.
' An explicit logout request may finish for its original token only.
sub clearAccountContext()
    clearPlaybackContext()
    outgoing = []
    for each pending in m.events
        if pending.path = "/Sessions/Logout" then outgoing.push(pending)
    end for
    m.events = outgoing
    if m.telemetry <> invalid
        j = m.telemetry.job
        if not record(j) or j.path <> "/Sessions/Logout"
            m.telemetry.unobserveField("reply")
            m.telemetry.control = "STOP"
            m.telemetry = invalid
        end if
    end if
    if m.keyboard <> invalid
        d = m.keyboard
        m.keyboard = invalid
        d.unobserveField("wasClosed")
        d.unobserveField("buttonSelected")
        d.close = true
    end if
    m.nextText = invalid
    m.loginName = ""
    m.switchTo = invalid
    m.keyboardMode = ""
end sub

sub closePlayback(done as boolean)
    owned = ownsPlayback()
    if owned and m.video <> invalid and m.started then playEvent("/Sessions/Playing/Stopped")
    if done then m.bookmark = 0
    if owned
        if not record(m.screen.item.UserData) then m.screen.item.UserData = {}
        m.screen.item.UserData.PlaybackPositionTicks = m.bookmark * 10000000#
    end if
    clearPlaybackContext()
    render()
end sub

sub postEvent(path as string, data as object)
    if m.token = "" then return
    job = {seq:0,op:"event",path:path,method:"POST",body:data,token:m.token,base:m.base,device:m.device,version:m.ver}
    ' Coalesce only adjacent updates for the same session. Never reorder a stop.
    last = m.events.count() - 1
    if path = "/Sessions/Playing/Progress" and last >= 0
        old = m.events[last]
        if old.path = path and old.body.ItemId = data.ItemId and old.token = m.token
            m.events[last] = job
            return
        end if
    end if
    if m.events.count() >= 8
        if path = "/Sessions/Playing/Progress" then return
        m.events.shift()
    end if
    m.events.push(job)
    sendEvent()
end sub

sub sendEvent()
    if m.telemetry <> invalid or m.events.count() = 0 then return
    m.telemetry = observedApiTask(m.events.shift(),"eventSent")
    m.telemetry.control = "RUN"
end sub

sub eventSent(e as object)
    if m.telemetry = invalid then return
    if not e.getRoSGNode().isSameNode(m.telemetry) then return
    r = e.getData()
    j = m.telemetry.job
    m.telemetry = invalid
    if (r.status = 401 or r.status = 403) and j.token = m.token and j.base = m.base and j.path <> "/Sessions/Logout"
        detachVideo()
        m.events = []
        forgetSession()
        m.note.text = "A sessão terminou. Entre novamente."
        return
    end if
    sendEvent()
end sub
