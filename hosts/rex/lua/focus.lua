-- Brings one pane to the front: `rex do focus.lua --args '{"session_id":…,"block_id":…}'`.
--
-- Focusing the block on the server makes its window the session's active
-- window. Showing that session in Rex for Mac is a client action, which the
-- app performs only with Remote Control on; without it, the pane is still
-- focused for the next time the session is opened, and the result says so.

-- A script can only call methods on the session it runs in until it attaches
-- to the whole server; without this it sees one session's agents.
rex.call("session.attach_all", { event_scope = "session" })

local session_id = rex.args.session_id
local block_id = rex.args.block_id
if type(session_id) ~= "string" or type(block_id) ~= "string" then
  error("focus.lua needs session_id and block_id")
end

local placed, err = rex.call("session.focus_block", { session_id = session_id, block_id = block_id })
if not placed then error(err or "could not focus the pane") end

local window_id = nil
local view = rex.call("session.view", { session_id = session_id }) or {}
window_id = view.active_window_id

local result = { focused = true, session_id = session_id, window_id = window_id, shown = false, clients = 0 }
local clients = rex.call("client.list") or {}
for _, c in ipairs(clients.clients or {}) do
  if c.info and c.info.kind == "app" and c.connection_state == "connected" then
    result.clients = result.clients + 1
    local ok, perr = rex.call("client.perform", {
      client_id = c.client_id,
      action = "session.select",
      args = { session_id = session_id, window_id = window_id },
    })
    if ok then
      result.shown = true
    else
      result.error = perr
    end
  end
end
return result
