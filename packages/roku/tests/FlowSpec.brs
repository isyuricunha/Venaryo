' Exercise the real SceneGraph handlers off-device. Only the screen widgets and
' result events are fixtures; no server is contacted and no player is emulated.
function payloadEvent(data as dynamic) as object
    return {data:data, getData: function() as dynamic
        return m.data
    end function}
end function

function widget() as object
    return {setFocus:function(focus as boolean) as boolean
        return true
    end function}
end function

sub expect(ok as boolean, message as string)
    if not ok
        print "FAILED FLOW: ";message
        stop
    end if
end sub

sub Main()
    m.base = "https://fixture.example.test/jellyfin"
    m.top = {}
    m.menu = widget()
    m.art = {}
    m.heading = {}
    m.profile = {}
    m.note = {}
    m.tag = {}
    m.hint = {}
    m.poll = {}
    m.watchdog = {}
    m.stack = []
    m.events = []
    m.candidates = []
    m.request = invalid
    m.video = invalid
    m.keyboard = invalid
    m.seq = 100
    m.screen = {kind:"login",index:0}
    m.token = ""
    m.userId = ""
    m.name = ""
    render()
    expect(m.rows[0].key = "quick","first action is remote-friendly pairing")
    received(payloadEvent({seq:99,op:"auth",status:200,value:{AccessToken:"old",User:{Id:"old",Name:"Old"}}}))
    expect(m.token = "","stale account result was ignored")
    received(payloadEvent({seq:100,op:"auth",status:200,value:{AccessToken:"fixture-token",User:{Id:"a",Name:"Viewer"}}}))
    expect(m.screen.kind = "home" and m.userId = "a","explicit login leads to home")
    saved = parseJson(m.top.persist.session)
    expect(saved.base = m.base and saved.token = "fixture-token","session bound to server")
    m.screen = {kind:"list",mode:"titles",title:"Catálogo",paged:true,offset:0,index:0}
    items = []
    for n = 0 to 23
        items.push({Id:"m"+n.toStr(),Name:"Película",Type:"Movie",Overview:"Sinopse"})
    end for
    received(payloadEvent({seq:100,op:"list",status:200,value:{Items:items,TotalRecordCount:25}}))
    expect(m.rows.count() = 26 and m.rows[24].key = "next","catalog has 24 titles/next/back")
    selected(payloadEvent(0))
    expect(m.screen.kind = "details" and m.rows[0].key = "play","remote opens a playable movie")
    m.screen = {kind:"list",mode:"profiles",title:"Perfis",paged:false,offset:0,index:0}
    receiveList([{user:{Id:"b",Name:"Família"},needs:"pin"}])
    expect(m.rows[0].key = "profile" and m.rows[0].profile.needs = "pin","PIN challenge preserved")
    m.screen = {kind:"list",mode:"sessions",title:"Dispositivos",paged:false,offset:0,index:0}
    realSessions = parseJson("{""total"":2,""sessions"":[{""device"":""Roku Ultra"",""current"":true,""lastUsedAt"":1798524300123},{""client"":""Desktop"",""current"":false,""lastUsedAt"":null}]}")
    receiveList(realSessions)
    expect(m.rows[0].title = "Roku Ultra  •  Esta sessão" and m.rows[0].detail = "Último acesso: 29/12/2026 às 03:05","numeric epoch milliseconds displayed in TV time and PT-BR format")
    expect(m.rows[1].title = "Desktop" and m.rows[1].detail = "Último acesso não informado","missing date displayed explicitly")
    m.screen = {kind:"quick",index:0}
    m.base = "https://fixture.example.test/jellyfin/u/stream"
    m.token = ""
    render()
    expect(m.request.job.op = "quickInfo" and m.request.job.base = m.base,"inspect pairing capabilities at the entry mount")
    received(payloadEvent({seq:m.seq,op:"quickInfo",status:200,value:{aiostreams:{features:{linkedSignIn:1}}}}))
    expect(m.request.job.op = "initCode" and m.request.job.base = "https://fixture.example.test/jellyfin","linked code issued on shared root")
    received(payloadEvent({seq:m.seq,op:"initCode",status:200,value:{Code:"123456",Secret:"opaque-secret"}}))
    expect(m.codeSecret = "opaque-secret" and instr(1,m.heading.text,"123456") > 0,"public code, private polling secret")
    expect(instr(1,m.heading.text,m.codeSecret) = 0 and m.poll.control = "start","no secret in UI")
    pollCode()
    expect(m.request.job.base = m.quickBase and m.request.job.op = "poll","same root used for polling")
    received(payloadEvent({seq:m.seq,op:"poll",status:200,value:{Authenticated:true}}))
    expect(m.request.job.op = "exchange" and m.request.job.base = m.quickBase,"same root used for redemption")
    received(payloadEvent({seq:m.seq,op:"exchange",status:200,value:{AccessToken:"linked-token",User:{Id:"a",Name:"Viewer"}}}))
    expect(m.base = "https://fixture.example.test/jellyfin" and m.userId = "a","redeemed identity uses its issuing API")
    saved = parseJson(m.top.persist.session)
    expect(saved.base = m.base and saved.token = "linked-token","persist only issuing base")
    resetCode()
    expect(m.codeSecret = "" and m.quickBase = "" and m.poll.control = "stop","back/cancel ends pending pairing")
    ' In Roku's native API Video.position is invalid before its first sample.
    m.screen = {kind:"details",index:0,item:{Id:"m0",Name:"Fixture",Type:"Movie"}}
    m.candidates = [{id:"s1",live:false},{id:"s2",live:false}]
    m.active = 0
    m.itemId = "m0"
    m.playOwner = m.userId
    m.playBase = m.base
    m.started = true
    m.bookmark = 63
    m.playSession = "fixture-play"
    m.device = "fixture-device"
    m.ver = "1.0.0"
    m.telemetry = {unobserveField:function(field as string) as boolean
        return true
    end function}
    m.bufferTicks = 0
    m.lastPosition = -1
    m.top.removeChild = function(node as object) as boolean
        return true
    end function
    m.video = {state:"buffering",position:invalid,unobserveField:function(field as string) as boolean
        return true
    end function}
    tickVideo()
    expect(m.bufferTicks = 1 and m.lastPosition = -1,"missing first sample starts deadline without throwing")
    m.video.state = "playing"
    playEvent("/Sessions/Playing")
    expect(m.events[0].body.PositionTicks = 630000000 and m.bookmark = 63,"startup without sample retains resume position")
    m.video.state = "paused"
    tickVideo()
    expect(m.bufferTicks = 0 and m.events.count() = 1,"paused without position does not recover")
    m.video.state = "playing"
    m.video.position = 65
    tickVideo()
    expect(m.bookmark = 65 and m.lastPosition = 65,"first real sample updates progress")
    m.video.state = "buffering"
    m.video.position = invalid
    tickVideo()
    tickVideo()
    expect(m.video = invalid and m.rows[0].key = "confirmResume","second unavailable sample offers safe fallback")
    expect(m.bookmark = 65 and m.lastPosition = 65,"stop with unavailable sample does not erase progress")
    expect(m.screen.item.UserData = invalid,"this title had no progress record yet")
    closePlayback(false)
    expect(m.screen.item.UserData.PlaybackPositionTicks = 650000000,"leaving preserves actual position")
    received(payloadEvent({seq:m.seq,op:"list",status:401,value:invalid}))
    expect(m.token = "" and m.screen.kind = "login" and m.top.persist.session = "","401 clears local session")
    ' A 503 during PlaybackInfo gets a real, scoped playback retry action.
    acceptAuth({AccessToken:"viewer-A",User:{Id:"aaa",Name:"A"}})
    m.screen = {kind:"details",index:0,item:{Id:"movie-a",Name:"Film A",Type:"Movie"}}
    m.playOwner = m.userId
    m.playBase = m.base
    m.itemId = "movie-a"
    received(payloadEvent({seq:m.seq,op:"playback",status:503,value:invalid}))
    expect(m.rows[0].key = "retryPlay" and ownsPlayback(),"playback failure does not offer a no-op redraw")
    previousSeq = m.seq
    selected(payloadEvent(0))
    j = m.request.job
    expect(m.seq = previousSeq + 1 and j.op = "playback" and j.path = "/Items/movie-a/PlaybackInfo" and j.method = "POST" and j.body.UserId = "aaa" and m.request.control = "RUN","one click resubmits exactly one request for current viewer and item")
    m.bookmark = 60
    m.candidates = [{id:"sa",live:false}]
    m.active = 0
    m.playSession = "session-a"
    m.events = [{path:"/Sessions/Playing/Progress"}]
    m.telemetry = {job:{token:m.token,base:m.base,path:"/Sessions/Playing/Progress"},isSameNode:function(other as object) as boolean
        return true
    end function}
    ack = {node:m.telemetry,getRoSGNode:function() as object
        return m.node
    end function,getData:function() as object
        return {status:401}
    end function}
    eventSent(ack)
    expect(m.token = "" and m.candidates.count() = 0 and m.bookmark = 0 and m.playSession = "" and m.itemId = "" and m.events.count() = 0,"beacon rejection clears all account-scoped media state")
    acceptAuth({AccessToken:"viewer-B",User:{Id:"bbb",Name:"B"}})
    openScreen({kind:"details",item:{Id:"movie-b",Name:"Film B",Type:"Movie",UserData:{PlaybackPositionTicks:90}}})
    bTitle = m.screen.item
    expect(not ownsPlayback(),"other viewer/title cannot inherit old session")
    expect(onKeyEvent("back",true) and m.screen.kind = "home" and bTitle.UserData.PlaybackPositionTicks = 90,"Back returns to B home without applying A bookmark")
    forgetSession()
    m.keyboardMode = "server"
    m.keyboard = {text:"https://second.example.test/jellyfin",isSameNode:function(other as object) as boolean
        return true
    end function,unobserveField:function(field as string) as boolean
        return true
    end function}
    msg = {node:m.keyboard,getData:function() as integer
        return 0
    end function,getRoSGNode:function() as object
        return m.node
    end function}
    keyboardButton(msg)
    expect(m.base <> m.keyboard.text and m.keyboard.close = true,"wait for native dialog dismissal before applying")
    keyboardClosed(msg)
    expect(m.base = "https://second.example.test/jellyfin" and m.nextText = invalid and m.keyboard = invalid,"dialog dismissed without relying on its event payload")
    m.keyboard = msg.node
    m.loginName = "temporary"
    keyboardClosed(msg)
    expect(m.loginName = "" and m.keyboard = invalid,"system Back clears pending sign-in and releases focus")
    ' Issue, poll and exchange must stay on the selected issuing API. A stock
    ' server and a personal mount never inherit the shared account picker.
    for each entry in [
        {base:"https://fixture.example.test/custom",info:{ServerName:"Jellyfin"}},
        {base:"https://fixture.example.test/jellyfin/u/personal",info:{aiostreams:{personal:true,features:{linkedSignIn:1}}}}
    ]
        m.base = entry.base
        openScreen({kind:"quick"})
        expect(m.request.job.op = "quickInfo" and m.request.job.token = "" and m.request.job.base = entry.base,"public capability probe never sends account token")
        received(payloadEvent({seq:m.seq,op:"quickInfo",status:200,value:entry.info}))
        expect(m.request.job.op = "initCode" and m.request.job.base = entry.base and m.request.job.token = "","stock/personal issues code at its original mount")
        received(payloadEvent({seq:m.seq,op:"initCode",status:200,value:{Code:"123456",Secret:"opaque-secret"}}))
        pollCode()
        expect(m.request.job.op = "poll" and m.request.job.base = entry.base and m.request.job.token = "","stock/personal polls same mount")
        received(payloadEvent({seq:m.seq,op:"poll",status:200,value:{Authenticated:true}}))
        expect(m.request.job.op = "exchange" and m.request.job.base = entry.base and m.request.job.token = "","stock/personal redeems on same mount")
        received(payloadEvent({seq:m.seq,op:"exchange",status:200,value:{AccessToken:"fixture-token",User:{Id:"viewer",Name:"Viewer"}}}))
        expect(m.base = entry.base and m.token = "fixture-token","stock/personal session persists on original mount")
        forgetSession()
    end for
    ' Reproduce the late success at expiry, across retry, and after Back.
    m.base = "https://fixture.example.test/jellyfin/u/stream"
    openScreen({kind:"quick"})
    received(payloadEvent({seq:m.seq,op:"quickInfo",status:200,value:{aiostreams:{features:{linkedSignIn:1}}}}))
    received(payloadEvent({seq:m.seq,op:"initCode",status:200,value:{Code:"123456",Secret:"opaque-secret"}}))
    pollCode()
    pending = m.seq
    m.pollTicks = 23
    pollCode()
    expect(m.seq > pending and m.request = invalid and m.codeSecret = "" and m.quickBase = "","expiry invalidates active poll sequence and target")
    received(payloadEvent({seq:pending,op:"poll",status:200,value:{Authenticated:true}}))
    expect(m.request = invalid and m.token = "" and m.heading.text = "Código expirado","expired poll cannot redeem empty secret")
    selected(payloadEvent(0))
    expect(m.request.job.op = "quickInfo" and m.request.job.base = m.base,"retry starts clean from original mount")
    received(payloadEvent({seq:pending,op:"poll",status:200,value:{Authenticated:true}}))
    expect(m.request.job.op = "quickInfo" and m.token = "","late old poll cannot alter new attempt")
    received(payloadEvent({seq:m.seq,op:"quickInfo",status:200,value:{aiostreams:{features:{linkedSignIn:1}}}}))
    received(payloadEvent({seq:m.seq,op:"initCode",status:200,value:{Code:"567890",Secret:"new-secret"}}))
    pollCode()
    received(payloadEvent({seq:m.seq,op:"poll",status:200,value:{Authenticated:true}}))
    redeemSeq = m.seq
    backScreen()
    received(payloadEvent({seq:redeemSeq,op:"exchange",status:200,value:{AccessToken:"late-token",User:{Id:"late",Name:"Late"}}}))
    expect(m.request = invalid and m.token = "" and m.screen.kind = "login","late exchange cannot sign in after Back")
    ' Even a result with the current sequence cannot redeem outside a valid attempt.
    m.screen = {kind:"quick",index:0}
    received(payloadEvent({seq:m.seq,op:"poll",status:200,value:{Authenticated:true}}))
    expect(m.request = invalid and m.token = "","no exchange without active target and secret")
    print "VENARYO_ROKU_FLOWS_OK"
end sub
