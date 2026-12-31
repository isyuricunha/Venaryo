sub init()
    m.top.backgroundColor = "0x0A1117FF"
    m.top.backgroundUri = ""
    m.menu = m.top.findNode("choices")
    m.heading = m.top.findNode("heading")
    m.profile = m.top.findNode("profile")
    m.hint = m.top.findNode("hint")
    m.note = m.top.findNode("description")
    m.tag = m.top.findNode("eyebrow")
    m.art = m.top.findNode("art")
    m.art.observeField("loadStatus","artLoaded")
    m.poll = m.top.findNode("poll")
    m.watchdog = m.top.findNode("watchdog")
    m.menu.observeField("itemSelected", "selected")
    m.menu.observeField("itemFocused", "focused")
    m.poll.observeField("fire", "pollCode")
    m.watchdog.observeField("fire", "tickVideo")
end sub

' All persistence belongs to the main thread, never disk I/O on the render thread.
sub bootstrap()
    state = m.top.bootstrap
    m.base = cleanServer(txt(state.server))
    if m.base = "" then m.base = "https://stream.yuricunha.com/jellyfin/u/stream"
    m.device = safeId(state.device)
    m.ver = txt(state.version)
    m.token = ""
    m.userId = ""
    m.name = ""
    m.codeSecret = ""
    m.quickBase = ""
    m.seq = 0
    m.stack = []
    m.rows = []
    m.candidates = []
    m.events = []
    m.video = invalid
    m.keyboard = invalid
    m.request = invalid
    m.telemetry = invalid
    m.keyboardMode = ""
    m.nextText = invalid
    m.screen = {kind:"login", index:0}
    saved = invalid
    if txt(state.session) <> "" then saved = parseJson(state.session)
    if record(saved) and txt(saved.base) = m.base and validToken(saved.token) and safeId(saved.userId) <> ""
        m.token = saved.token
        m.userId = saved.userId
        m.screen = {kind:"restore",index:0}
    end if
    render()
end sub

function actionRow(key as string, title as string, detail = "" as string) as object
    return {key:key,title:title,detail:detail}
end function

sub showRows(heading as string, rows as object, note = "" as string)
    m.rows = rows
    m.heading.text = heading
    m.screenNote = note
    m.hint.text = "↑ ↓  Escolher     •     OK  Abrir     •     Voltar  Retornar"
    m.profile.text = m.name
    content = CreateObject("roSGNode","ContentNode")
    for each row in rows
        n = content.createChild("ContentNode")
        n.title = row.title
    end for
    i = m.screen.index
    m.menu.content = content
    if i = invalid or i < 0 or i >= rows.count() then i = 0
    if rows.count() > 0 then m.menu.jumpToItem = i
    updateSide(i)
    if m.video = invalid and m.keyboard = invalid then m.menu.setFocus(true)
end sub

sub focused(e as object)
    i = e.getData()
    if i >= 0 and i < m.rows.count()
        m.screen.index = i
        updateSide(i)
    end if
end sub

sub updateSide(i as integer)
    detail = m.screenNote
    label = "VENARYO  /  TV"
    uri = "pkg:/images/mark.png"
    if i >= 0 and i < m.rows.count()
        row = m.rows[i]
        if txt(row.detail) <> "" then detail = row.detail
        if record(row.item)
            it = row.item
            if txt(it.Overview) <> "" then detail = left(it.Overview,380)
            if record(it.ImageTags) and txt(it.ImageTags.Primary) <> "" and safeId(it.Id) <> "" then uri = m.base + "/Items/" + it.Id + "/Images/Primary?MaxWidth=240&quality=80"
            if it.ProductionYear <> invalid then label = "CATÁLOGO  /  " + str(it.ProductionYear).trim()
        end if
    end if
    m.note.text = detail
    m.tag.text = label
    if m.art.uri <> uri then m.art.uri = uri
end sub

sub artLoaded(e as object)
    if e.getData() = "failed" and m.art.uri <> "pkg:/images/mark.png" then m.art.uri = "pkg:/images/mark.png"
end sub

sub stopRequest()
    m.seq++
    if m.request <> invalid
        m.request.unobserveField("reply")
        m.request.control = "STOP"
        m.request = invalid
    end if
end sub

sub callApi(op as string, path as string, method = "GET" as string, body = invalid as dynamic, target = "" as string)
    stopRequest()
    if target = "" then target = m.base
    token = m.token
    if op = "quickInfo" or op = "initCode" or op = "poll" or op = "exchange" then token = ""
    job = {seq:m.seq, op:op, base:target, path:path, method:method, body:body, token:token, device:m.device, version:m.ver}
    m.request = observedApiTask(job,"received")
    m.request.control = "RUN"
end sub

sub resetCode()
    m.poll.control = "stop"
    m.codeSecret = ""
    m.quickBase = ""
    m.pollTicks = 0
end sub

sub openScreen(s as object)
    stopRequest()
    resetCode()
    m.stack.push(m.screen)
    s.index = 0
    m.screen = s
    render()
end sub

sub backScreen()
    stopRequest()
    resetCode()
    if m.stack.count() > 0
        m.screen = m.stack.pop()
    else if m.token <> ""
        m.screen = {kind:"home", index:0}
    else
        m.screen = {kind:"login", index:0}
    end if
    render()
end sub

sub render()
    k = m.screen.kind
    if k = "login"
        showRows("Entrar no Venaryo", [actionRow("quick","Entrar com código","Aprove no celular já conectado. O código aparece aqui na TV."),actionRow("name","Usuário e senha","Use a sua conta do servidor."),actionRow("server","Alterar servidor",m.base)])
    else if k = "restore"
        showRows("Conectando", [actionRow("logout","Esquecer esta sessão")], "Conferindo sua conta no servidor.")
        callApi("restore", "/Users/Me")
    else if k = "home"
        showRows("O que vamos assistir?", [actionRow("resume","Continuar assistindo","Volte de onde parou neste perfil."),actionRow("views","Catálogos","Explore os catálogos que seu servidor oferece."),actionRow("search","Buscar","Procure um filme ou uma série pelo nome."),actionRow("profiles","Trocar perfil","Abra outro perfil permitido para sua conta."),actionRow("sessions","Dispositivos","Veja as sessões recentes da sua conta."),actionRow("logout","Sair desta TV","Remove a conta salva deste aparelho.")])
    else if k = "quick"
        resetCode()
        showRows("Acesso rápido", [actionRow("back","Cancelar")], "Pedindo um código ao servidor…")
        callApi("quickInfo","/System/Info/Public")
    else if k = "list"
        showRows(m.screen.title, [actionRow("back","Voltar")], "Consultando o servidor…")
        callApi("list",m.screen.path)
    else if k = "details"
        it = m.screen.item
        queue = []
        if it.Type = "Series"
            queue.push(actionRow("seasons","Ver temporadas"))
        else
            queue.push(actionRow("play","Assistir"))
        end if
        queue.push(actionRow("back","Voltar"))
        for each row in queue
            row.item = it
        end for
        showRows(txt(it.Name),queue,"Detalhes indisponíveis.")
    end if
end sub

sub listPage(title as string, mode as string, path as string, paged = false as boolean)
    s = {kind:"list",title:title,mode:mode,basePath:path,path:path,paged:paged,offset:0}
    if paged then s.path = path + "&Limit=24&StartIndex=0"
    openScreen(s)
end sub

sub selectList(it as object)
    id = safeId(it.Id)
    if id = "" then return
    k = txt(it.Type)
    fields = "&Fields=Overview,ImageTags,UserData"
    if k = "Season"
        parentId = safeId(it.SeriesId)
        if parentId = "" then parentId = safeId(m.screen.seriesId)
        if parentId = "" then return
        listPage(txt(it.Name),"titles","/Shows/" + parentId + "/Episodes?SeasonId=" + id + fields,true)
    else if k = "Movie" or k = "Series" or k = "Episode" or k = "Video"
        openScreen({kind:"details",item:it})
    else if it.IsFolder = true or k = "CollectionFolder" or k = "UserView" or k = "Folder"
        listPage(txt(it.Name),"titles","/Items?ParentId=" + id + fields,true)
    end if
end sub

sub selected(e as object)
    idx = e.getData()
    if idx < 0 or idx >= m.rows.count() then return
    r = m.rows[idx]
    k = r.key
    if k = "back"
        backScreen()
    else if k = "retry"
        render()
    else if k = "retryPlay"
        if ownsPlayback() then beginPlayback()
    else if k = "quick"
        openScreen({kind:"quick"})
    else if k = "name" or k = "server" or k = "search"
        promptText(k)
    else if k = "logout"
        clearAccountContext()
        if m.token <> "" then postEvent("/Sessions/Logout",{})
        forgetSession()
    else if k = "views"
        listPage("Catálogos","titles","/Users/" + m.userId + "/Views")
    else if k = "resume"
        listPage("Continuar assistindo","titles","/Users/" + m.userId + "/Items/Resume?MediaTypes=Video&Fields=Overview,ImageTags",true)
    else if k = "sessions"
        listPage("Seus dispositivos","sessions","/Venaryo/Sessions?page=0")
    else if k = "profiles"
        listPage("Escolha o perfil","profiles","/AIOStreams/Users")
    else if k = "seasons"
        it = m.screen.item
        id = safeId(it.Id)
        listPage("Temporadas","titles","/Shows/" + id + "/Seasons?Fields=Overview,ImageTags")
        m.screen.seriesId = id
    else if k = "item"
        selectList(r.item)
    else if k = "profile"
        m.switchTo = r.profile
        if txt(m.switchTo.needs) <> ""
            promptText("pin")
        else
            switchProfile("")
        end if
    else if k = "next" or k = "previous"
        delta = 24
        if k = "previous" then delta = -24
        m.screen.offset += delta
        m.screen.index = 0
        m.screen.path = m.screen.basePath + "&Limit=24&StartIndex=" + str(m.screen.offset).trim()
        render()
    else if k = "confirmResume" or k = "confirmStart"
        if k = "confirmStart" then m.bookmark = 0
        nextCandidate()
    else if k = "finishRecovery"
        closePlayback(false)
    else if k = "play"
        beginPlayback()
    end if
end sub

sub forgetSession()
    clearAccountContext()
    stopRequest()
    resetCode()
    m.top.persist = {server:m.base, session:""}
    m.token = ""
    m.userId = ""
    m.name = ""
    m.loginName = ""
    m.stack = []
    m.screen = {kind:"login",index:0}
    render()
end sub

sub promptText(mode as string)
    d = CreateObject("roSGNode", "StandardKeyboardDialog")
    if mode = "server"
        d.title = "Endereço HTTPS do servidor"
        d.text = m.base
    else if mode = "name"
        d.title = "Usuário ou e-mail"
    else if mode = "password"
        d.title = "Senha da sua conta"
    else if mode = "pin"
        d.title = "Autenticar este perfil"
        if m.switchTo.needs = "pin" then d.title = "PIN deste perfil"
        if m.switchTo.needs = "password-pin" then d.title = "Senha e PIN (senha/PIN)"
    else
        d.title = "Buscar filme ou série"
    end if
    if mode = "password" or mode = "pin"
        d.keyboardDomain = "password"
        d.textEditBox.secureMode = true
    end if
    d.buttons = ["Continuar","Cancelar"]
    d.observeField("buttonSelected","keyboardButton")
    d.observeField("wasClosed","keyboardClosed")
    m.nextText = invalid
    m.keyboard = d
    m.keyboardMode = mode
    m.top.dialog = d
end sub

sub keyboardClosed(e as object)
    if m.keyboard = invalid then return
    if not e.getRoSGNode().isSameNode(m.keyboard) then return
    ' wasClosed is an event with no boolean payload; Back also triggers it.
    submitted = m.nextText
    m.nextText = invalid
    m.keyboard = invalid
    m.keyboardMode = ""
    m.menu.setFocus(true)
    if record(submitted)
        applyText(submitted.mode,submitted.value)
    else
        m.loginName = ""
    end if
end sub

sub keyboardButton(e as object)
    if m.keyboard = invalid then return
    d = e.getRoSGNode()
    if not d.isSameNode(m.keyboard) then return
    m.nextText = invalid
    if e.getData() = 0 and len(d.text) <= 512 then m.nextText = {mode:m.keyboardMode,value:d.text}
    d.unobserveField("buttonSelected")
    ' Wait for actual dismissal before showing the next dialog; native keyboards
    ' can close asynchronously and an older close must never dismiss a newer one.
    d.close = true
end sub

sub applyText(mode as string,v as string)
    if mode = "server"
        addr = cleanServer(v)
        if addr = ""
            m.note.text = "Use um endereço HTTPS válido, sem usuário ou senha na URL."
        else if addr <> m.base
            forgetSession()
            m.base = addr
            m.top.persist = {server:m.base, session:""}
            render()
        end if
    else if mode = "name"
        m.loginName = v.trim()
        if m.loginName <> "" then promptText("password")
    else if mode = "password"
        name = m.loginName
        m.loginName = ""
        callApi("auth","/Users/AuthenticateByName","POST",{Username:name,Pw:v})
    else if mode = "pin"
        switchProfile(v)
    else if mode = "search" and v.trim() <> ""
        listPage("Busca: " + left(v,40),"titles","/Items?Recursive=true&IncludeItemTypes=Movie,Series&Fields=Overview,ImageTags&SearchTerm=" + v.trim().encodeUriComponent(),true)
    end if
end sub

sub switchProfile(secret as string)
    id = safeId(m.switchTo.user.Id)
    if id <> "" then callApi("switch","/AIOStreams/Token","POST",{UserId:id,Pw:secret})
end sub

sub pollCode()
    if m.screen.kind <> "quick" or not validToken(m.codeSecret) or not validServer(m.quickBase) then return
    m.pollTicks++
    if m.pollTicks >= 24
        ' An in-flight poll may still deliver a successful reply. Invalidate its
        ' sequence before clearing the secret and target so it cannot redeem.
        stopRequest()
        resetCode()
        showRows("Código expirado",[actionRow("retry","Gerar outro código"),actionRow("back","Voltar")],"O código anterior não será usado.")
    else if m.request = invalid
        callApi("poll","/QuickConnect/Connect?secret=" + m.codeSecret.encodeUriComponent(),"GET",invalid,m.quickBase)
    end if
end sub

sub acceptAuth(v as dynamic, target = "" as string)
    if not record(v) or not record(v.User)
        failed("O servidor não retornou uma conta válida.")
        return
    end if
    if not validToken(v.AccessToken) or safeId(v.User.Id) = ""
        failed("O servidor não retornou uma sessão válida.")
        return
    end if
    clearAccountContext()
    resetCode()
    if target <> "" then m.base = target
    m.token = v.AccessToken
    m.userId = v.User.Id
    m.name = txt(v.User.Name)
    m.top.persist = {server:m.base,session:formatJson({base:m.base,token:m.token,userId:m.userId})}
    m.stack = []
    m.screen = {kind:"home",index:0}
    render()
end sub

sub failed(msg as string, op = "" as string)
    resetCode()
    if op = "playback" and ownsPlayback()
        showRows("Não foi possível reproduzir", [actionRow("retryPlay","Tentar novamente"),actionRow("finishRecovery","Voltar ao título")],msg)
    else if m.screen.kind = "restore"
        showRows("Servidor indisponível", [actionRow("retry","Reconectar"),actionRow("logout","Esquecer esta sessão")],msg)
    else
        showRows("Não foi possível continuar", [actionRow("retry","Tentar novamente"),actionRow("back","Voltar")],msg)
    end if
end sub

sub received(e as object)
    result = e.getData()
    if not record(result) or result.seq <> m.seq then return
    m.request = invalid
    op = result.op
    v = result.value
    ok = result.status >= 200 and result.status < 300
    if not ok
        if op = "poll" and (result.status = 0 or result.status >= 500) then return
        if (result.status = 401 or result.status = 403) and m.token <> "" and op <> "switch"
            forgetSession()
            m.note.text = "A sessão terminou. Entre novamente."
        else
            msg = "O servidor não respondeu. Tente novamente ou volte."
            if result.status = 401 or result.status = 403 then msg = "Acesso recusado. Confira sua conta ou o PIN do perfil."
            if op = "initCode" and result.status = 403 then msg = "O acesso rápido está desativado. Entre com usuário e senha."
            if op = "profiles" or result.status = 404 then msg = "Este recurso não está disponível neste servidor."
            failed(msg,op)
        end if
        return
    end if
    if op = "restore"
        if record(v) and safeId(v.Id) = m.userId
            m.name = txt(v.Name)
            m.screen = {kind:"home",index:0}
            render()
        else
            forgetSession()
        end if
    else if op = "auth" or op = "switch"
        acceptAuth(v)
    else if op = "exchange"
        if m.screen.kind <> "quick" or not validServer(m.quickBase) then return
        acceptAuth(v,m.quickBase)
    else if op = "quickInfo"
        if m.screen.kind <> "quick" then return
        m.quickBase = quickConnectTarget(m.base,v)
        if not validServer(m.quickBase)
            failed("O endereço para acesso rápido não é válido.")
            return
        end if
        callApi("initCode","/QuickConnect/Initiate","POST",{},m.quickBase)
    else if op = "initCode"
        if m.screen.kind <> "quick" or not validServer(m.quickBase) then return
        if not record(v) or not validToken(v.Secret) or txt(v.Code) = ""
            failed("Não foi possível gerar um código.")
            return
        end if
        m.codeSecret = v.Secret
        m.pollTicks = 0
        showRows("Seu código: " + txt(v.Code),[actionRow("back","Cancelar")],"Abra o acesso rápido no celular já conectado e confirme este código.")
        m.poll.control = "start"
    else if op = "poll"
        if m.screen.kind <> "quick" or not validToken(m.codeSecret) or not validServer(m.quickBase) then return
        if record(v) and v.Authenticated = true
            secret = m.codeSecret
            m.poll.control = "stop"
            m.codeSecret = ""
            callApi("exchange","/Users/AuthenticateWithQuickConnect","POST",{Secret:secret},m.quickBase)
        end if
    else if op = "list"
        receiveList(v)
    else if op = "playback"
        playbackReady(v)
    end if
end sub

sub receiveList(v as dynamic)
    rows = []
    s = m.screen
    if s.mode = "profiles" and arrayOf(v)
        for each p in v
            if record(p) and record(p.user) and safeId(p.user.Id) <> "" and rows.count() < 100
                rows.push({key:"profile",title:txt(p.user.Name),profile:p,detail:"Abra este perfil na TV."})
            end if
        end for
    else if s.mode = "sessions" and record(v) and arrayOf(v.sessions)
        for each dev in v.sessions
            if record(dev) and rows.count() < 50
                deviceLabel = txt(dev.device)
                if deviceLabel = "" then deviceLabel = txt(dev.client)
                if deviceLabel = "" then deviceLabel = "Dispositivo"
                if dev.current = true then deviceLabel += "  •  Esta sessão"
                rows.push(actionRow("noop",deviceLabel,lastUsedLabel(dev.lastUsedAt)))
            end if
        end for
    else if s.mode = "titles" and record(v) and arrayOf(v.Items)
        for each it in v.Items
            if record(it) and safeId(it.Id) <> "" and rows.count() < 100
                title = txt(it.Name)
                if title = "" then title = "Sem título"
                rows.push({key:"item",title:title,item:it,detail:"Pressione OK para abrir."})
            end if
        end for
        if s.paged and v.Items.count() >= 24
            if v.TotalRecordCount = invalid or (s.offset + v.Items.count() < v.TotalRecordCount) then rows.push(actionRow("next","Próxima página  ›"))
        end if
    else
        failed("O servidor não ofereceu esta lista.")
        return
    end if
    if s.paged and s.offset > 0 then rows.push(actionRow("previous","‹  Página anterior"))
    note = "Escolha uma opção com o controle."
    if rows.count() = 0 then note = "Nada por aqui ainda. Tente outro catálogo ou outra busca."
    rows.push(actionRow("back","Voltar"))
    showRows(s.title,rows,note)
end sub

function onKeyEvent(key as string, press as boolean) as boolean
    if not press or key <> "back" then return false
    if m.keyboard <> invalid then return false
    if m.video <> invalid
        closePlayback(false)
        return true
    end if
    if m.candidates.count() > 0 and m.screen.kind = "details"
        closePlayback(false)
        return true
    end if
    if m.stack.count() > 0
        backScreen()
        return true
    end if
    return false
end function
