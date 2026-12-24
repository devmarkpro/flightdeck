-- One snapshot of every terminal on this Rex server, for Flightdeck's Rex
-- adapter: `rex do snapshot.lua`. Reading it all in one script costs one
-- process instead of three per pane.
--
-- Only what an agent list needs leaves the server: status records, the pane's
-- folder and title, and the resume records' commands, from which the adapter
-- reads the harness's session id. Screen contents are never read.

local TERMINAL = "com.superlogical.terminal"
local out = { v = 1, sessions = {} }

local function call(session_id, block_id, method)
  local r = rex.call("block.method", { session_id = session_id, block_id = block_id, method = method, args = {} })
  return r
end

-- A script can only call methods on the session it runs in until it attaches
-- to the whole server; without this it sees one session's agents.
rex.call("session.attach_all", { event_scope = "session" })

local list = rex.call("session.list") or {}
for _, s in ipairs(list.sessions or {}) do
  local view = rex.call("session.view", { session_id = s.session_id }) or {}
  local blocks = rex.call("session.list_blocks", { session_id = s.session_id }) or {}
  local entry = {
    session_id = s.session_id,
    label = s.label,
    active_window_id = view.active_window_id,
    windows = {},
    blocks = {},
  }
  for _, w in ipairs(view.windows or {}) do
    table.insert(entry.windows, { window_id = w.window_id, label = w.label, focused_block_id = w.focused_block_id })
  end
  for _, b in ipairs(blocks.blocks or {}) do
    if b.creator_name == TERMINAL then
      table.insert(entry.blocks, {
        block_id = b.block_id,
        window_id = b.window_id,
        label = b.label,
        placement = b.placement,
        status = call(s.session_id, b.block_id, "program_status"),
        resume = call(s.session_id, b.block_id, "program_resume_records"),
        pwd = call(s.session_id, b.block_id, "pwd"),
        title = call(s.session_id, b.block_id, "title"),
      })
    end
  end
  table.insert(out.sessions, entry)
end

return out
