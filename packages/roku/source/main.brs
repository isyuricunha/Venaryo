sub Main()
    reg = CreateObject("roRegistrySection", "Venaryo")
    device = reg.read("device")
    if device = ""
        device = CreateObject("roDeviceInfo").getRandomUUID()
        reg.write("device",device)
        reg.flush()
    end if
    screen = CreateObject("roSGScreen")
    port = CreateObject("roMessagePort")
    screen.setMessagePort(port)
    scene = screen.createScene("VenaryoScene")
    scene.observeField("persist",port)
    scene.bootstrap = {server:reg.read("server"),session:reg.read("session"),device:device,version:CreateObject("roAppInfo").getVersion()}
    screen.show()
    while true
        event = wait(0,port)
        if type(event) = "roSGScreenEvent"
            if event.isScreenClosed() then return
        else if type(event) = "roSGNodeEvent"
            if event.getField() = "persist"
                payload = event.getData()
                if payload.session = ""
                    reg.delete("session")
                else
                    reg.write("session",payload.session)
                end if
                reg.write("server",payload.server)
                reg.flush()
            end if
        end if
    end while
end sub
