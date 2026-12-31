sub check(ok as boolean, label as string)
    if not ok
        print "FAILED: "; label
        stop
    end if
end sub

sub Main()
    base = "https://tv.example.test/jellyfin"
    check(validServer(base),"TLS base")
    check(not validServer("http://tv.example.test"),"cleartext credentials rejected")
    check(not validServer("https://viewer:password@tv.example.test"),"userinfo rejected")
    check(not validServer("https://tv.example.test/jellyfin?target=other"),"query rejected")
    check(not validServer("https://tv.example.test/../unrelated"),"relative path rejected")
    check(cleanServer(base + "/") = base,"trailing slash")
    linked = {aiostreams:{features:{linkedSignIn:1}}}
    check(quickConnectTarget(base + "/u/stream",linked) = base,"linked picker pairs on unscoped API")
    check(quickConnectTarget(base + "/u/stream",{}) = base + "/u/stream","ordinary alias remains scoped")
    check(quickConnectTarget(base + "/p/private",linked) = base + "/p/private","personal address remains scoped")
    check(quickConnectTarget(base + "/u/stream",{aiostreams:{personal:true,features:{linkedSignIn:1}}}) = base + "/u/stream","personal info never broadens scope")
    check(quickConnectTarget(base,linked) = base,"root remains root")
    check(quickConnectTarget("https://stock.example.test/jellyfin/u/stream",{}) = "https://stock.example.test/jellyfin/u/stream","stock response never broadens")
    check(quickConnectTarget(base + "/u/stream",{aiostreams:{features:{linkedSignIn:"1"}}}) = base + "/u/stream","non-numeric flag never broadens")
    check(quickConnectTarget(base + "/u/stream",{aiostreams:{features:{linkedSignIn:0}}}) = base + "/u/stream","disabled flag never broadens")
    check(quickConnectTarget("https://fixture.example.test/custom/jellyfin/u/stream",linked) = "https://fixture.example.test/custom/jellyfin/u/stream","no inferred custom prefix")
    check(safeId("../episode?id=A") = "","route component boundary")
    check(timeSeconds(invalid) = 0 and timeSeconds("unknown") = 0 and timeSeconds(-1) = 0,"new episode without valid prior history")
    check(timeSeconds(450000000) = 45,"Jellyfin ticks to seconds")
    check(not isHttpMedia("file:///etc/passwd"),"non-HTTP scheme")
    check(not isHttpMedia("https://me:secret@media.example.test/a"),"media credentials blocked")
    item = "item-one"
    token = "mocktoken"
    src = []
    gate = "https://fixture.example.test/af/r/0123456789abcdef0123456789abcdef.mp4"
    check(needsBrowserGrant("https://fixture.example.test/jellyfin/u/stream",gate),"unsigned gated Venaryo route")
    check(not needsBrowserGrant(base,gate),"foreign applications are not the Venaryo gateway")
    check(playableSources({MediaSources:[{Id:"cookie",Path:gate}]},"https://fixture.example.test/jellyfin",item,token).count() = 0,"no viewer credentials attached to private gateway")
    src.push({Type:"Placeholder",Id:"x",Path:"https://test.example/bogus.mp4"})
    src.push({Id:"m",Path:"https://media.example.test/never",VenaryoRequiresMediation:true})
    src.push({Id:"h",Path:"https://media.example.test/never",RequiredHttpHeaders:{"Cookie":"redacted"}})
    src.push({Id:"one",Path:"https://media.example.test/v.m3u8?t=fixture",Container:"hls"})
    src.push({Id:"duplicate",Path:"https://media.example.test/v.m3u8?t=fixture"})
    src.push({Id:"nope",Path:"script:skip"})
    for i = 0 to 8
        src.push({Id:"s" + i.toStr(),Path:"https://media.example.test/v" + i.toStr() + ".mp4"})
    end for
    result = playableSources({MediaSources:src},base,item,token)
    check(result.count() = 6,"six distinct compatible candidates")
    check(result[0].id = "one" and result[0].format = "hls","selection order")
    check(result[1].id = "s0","dedup by URL")
    check(instr(1,result[0].url,token) = 0,"viewer token stays off CDN")
    check(playableSources({MediaSources:src,ErrorCode:"NotAllowed"},base,item,token).count() = 0,"server denial")
    check(playableSources(invalid,base,item,token).count() = 0,"invalid response")
    check(recoveryAction(true,0,false) = "next","automatically skip failed initial source")
    check(recoveryAction(true,45,false) = "ask","different VOD track/cut requires consent")
    check(recoveryAction(false,0,false) = "exhausted","bounded retries")
    check(recoveryAction(true,120,true) = "next","live has no bookmark")
    check(videoIdleTick("paused",45,45,1) = 0,"manual pause is never a stall")
    check(videoIdleTick("playing",46,45,1) = 0,"progress clears deadline")
    check(videoIdleTick("buffering",0,0,1) = 2,"stalled startup reaches deadline")
    check(clockTime(145) = "2:25","human resume position")
    check(samplePosition(invalid) = -1 and samplePosition("17") = -1,"unknown is distinct from position zero")
    check(samplePosition(0) = 0 and samplePosition(9.5) = 9.5,"valid zero and fractional positions")
    check(videoIdleTick("buffering",invalid,invalid,0) = 1,"absent startup sample keeps timeout")
    check(videoIdleTick("playing",invalid,34,1,true) = 0,"opaque live timeline is not a stall")
    check(lastUsedLabel(-1) = "Último acesso não informado" and lastUsedLabel("2026-12-29") = "Último acesso não informado","malformed timestamps")
    check(lastUsedLabel(2147483648000#) = "Último acesso não informado","timestamps outside legacy safe range")
    check(lastUsedLabel(1798506300000#) = "Último acesso: 28/12/2026 às 22:05","TV timezone crosses calendar day during formatting")
    print "VENARYO_ROKU_FIXTURES_OK"
end sub
