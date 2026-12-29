' Own the SceneGraph callback boundary; foreground and telemetry tasks use the
' same native transport. The caller assigns its live reference before RUN.
function observedApiTask(job as object, callback as string) as object
    task = CreateObject("roSGNode", "VenaryoApiTask")
    task.job = job
    task.observeField("reply",callback)
    return task
end function
