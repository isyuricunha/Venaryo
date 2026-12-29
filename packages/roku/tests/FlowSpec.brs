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
    m.screen = {kind:"quick",index:0}
    received(payloadEvent({seq:m.seq,op:"initCode",status:200,value:{Code:"123456",Secret:"opaque-secret"}}))
    expect(m.codeSecret = "opaque-secret" and instr(1,m.heading.text,"123456") > 0,"public code, private polling secret")
    expect(instr(1,m.heading.text,m.codeSecret) = 0 and m.poll.control = "start","no secret in UI")
    resetCode()
    expect(m.codeSecret = "" and m.poll.control = "stop","back/cancel ends pending pairing")
    received(payloadEvent({seq:m.seq,op:"list",status:401,value:invalid}))
    expect(m.token = "" and m.screen.kind = "login" and m.top.persist.session = "","401 clears local session")
    print "VENARYO_ROKU_FLOWS_OK"
end sub
