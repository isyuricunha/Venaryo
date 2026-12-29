' Host-only adapter: record the actual request built by the UI, without
' requiring a Roku render thread, network connection, or production account.
function observedApiTask(job as object, callback as string) as object
    return {job:job,callback:callback,control:"STOP",unobserveField:function(field as string) as boolean
        return field = "reply"
    end function}
end function
