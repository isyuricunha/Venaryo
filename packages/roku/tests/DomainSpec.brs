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
    check(safeId("../episode?id=A") = "","route component boundary")
    check(timeSeconds(450000000) = 45,"Jellyfin ticks to seconds")
    check(not isHttpMedia("file:///etc/passwd"),"non-HTTP scheme")
    check(not isHttpMedia("https://me:secret@media.example.test/a"),"media credentials blocked")
    item = "item-one"
    token = "mocktoken"
    src = []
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
    print "VENARYO_ROKU_FIXTURES_OK"
end sub
