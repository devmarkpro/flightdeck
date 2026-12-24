-- Flightdeck for Rex: command palette actions for the agents running in Rex.
--
--   require("flightdeck").setup{}            -- in ~/.config/rex/init.lua
--
-- Actions (search the palette for "Flightdeck"):
--   Next Waiting Agent      the oldest agent that needs you, then the next
--   Review Finished Agent   a finished agent you haven't looked at yet
--   Agents…                 every agent on this server, by status
--   Search Sessions…        history from every harness, to resume or fork
--   New Agent…              start a harness in the focused pane's folder
--   Orbit                   open or close the Orbit panel on the right of this tab
--
-- setup{} takes, all optional:
--   keys  = { waiting = "cmd+shift+j", review = "cmd+shift+k", sessions = "cmd+shift+o", orbit = "cmd+shift+b" }
--   orbit = { ratio = 0.7 }             -- the share of the tab your panes keep
--   node  = "/absolute/path/to/node"   -- default: the node that ran install.mjs
--   root  = "/absolute/path/to/flightdeck"
--
-- No key is bound unless you ask, so Flightdeck never takes one of yours.
-- Session search runs the indexer with node; everything else reads Rex's own
-- program status reports and needs nothing else installed.

local M = {}

local TERMINAL = "com.superlogical.terminal"
local SHELL_FLAVOR = "com.superlogical.terminal.shell"

-- BEGIN GENERATED HARNESSES (node tools/generate.mjs; do not edit by hand)
local HARNESSES = {
  { id = "claude", name = "Claude Code", short = "Claude", bin = "claude", resume = { "--resume", "{id}" }, fork = { "--resume", "{id}", "--fork-session" }, apps = { "claude-code", "claude" } },
  { id = "codex", name = "Codex", short = "Codex", bin = "codex", resume = { "resume", "{id}" }, fork = { "fork", "{id}" }, apps = { "codex" } },
  { id = "antigravity", name = "Antigravity", short = "Antigravity", bin = "agy", resume = { "--conversation", "{id}" }, fork = nil, apps = { "antigravity", "agy" } },
  { id = "opencode", name = "OpenCode", short = "OpenCode", bin = "opencode", resume = { "--session", "{id}" }, fork = nil, apps = { "opencode" } },
  { id = "pi", name = "Pi", short = "Pi", bin = "pi", resume = { "--session", "{file|id}" }, fork = { "--fork", "{file|id}" }, apps = { "pi" } },
  { id = "omp", name = "Oh My Pi", short = "Oh My Pi", bin = "omp", resume = { "--session", "{file|id}" }, fork = { "--fork", "{file|id}" }, apps = { "omp" } },
  { id = "imported", name = "Imported", short = "Imported", bin = nil, resume = nil, fork = nil, apps = {} },
}
-- END GENERATED HARNESSES

local byId, byApp = {}, {}
for _, h in ipairs(HARNESSES) do
  byId[h.id] = h
  for _, app in ipairs(h.apps) do byApp[app] = h end
end

local opts = {}
-- Finished agents already looked at, by pane and report time. Lives as long
-- as the server, which is as long as Rex's own tab markers do.
local seen = {}

-- ---------------------------------------------------------------- helpers

local function list(x)
  if type(x) ~= "table" then return {} end
  return x
end

local function home()
  return os.getenv("HOME") or os.getenv("USERPROFILE") or ""
end

local function readFile(file)
  local f = io.open(file, "r")
  if not f then return nil end
  local text = f:read("*a")
  f:close()
  return text
end

local function basename(p)
  if not p then return nil end
  return (p:gsub("[/\\]+$", "")):match("([^/\\]+)$") or p
end

local function tilde(p)
  if not p then return "" end
  local h = home()
  if h ~= "" and p:sub(1, #h) == h then return "~" .. p:sub(#h + 1) end
  return p
end

local function pwdPath(pwd)
  local raw = type(pwd) == "table" and pwd.pwd or pwd
  if type(raw) ~= "string" or raw == "" then return nil end
  local path = raw:match("^file://[^/]*(/.*)$")
  if not path then return raw end
  return (path:gsub("%%(%x%x)", function(h) return string.char(tonumber(h, 16)) end))
end

local function ago(ms)
  if type(ms) ~= "number" then return "" end
  local s = math.max(0, os.time() - math.floor(ms / 1000))
  if s < 60 then return "now" end
  if s < 3600 then return math.floor(s / 60) .. "m" end
  if s < 86400 then return math.floor(s / 3600) .. "h" end
  return math.floor(s / 86400) .. "d"
end

-- Rex reports times as ISO 8601; only their order matters here.
local function isoKey(iso)
  return type(iso) == "string" and iso or ""
end

local function fill(template, session)
  local out = {}
  for _, t in ipairs(template) do
    if t == "{id}" then
      table.insert(out, session.id)
    elseif t == "{file|id}" then
      table.insert(out, session.file or session.id)
    else
      table.insert(out, t)
    end
  end
  return out
end

local function command(session, kind)
  local h = byId[session.harness]
  if not h or not h.bin or session.backup_only then return nil end
  local template = kind == "fork" and h.fork or h.resume
  if not template then return nil end
  local argv = fill(template, session)
  table.insert(argv, 1, h.bin)
  return argv
end

local function shellQuote(argv)
  local parts = {}
  for _, a in ipairs(argv) do
    if a:match("^[%w%._/:=@%-]+$") then
      table.insert(parts, a)
    else
      table.insert(parts, "'" .. a:gsub("'", "'\\''") .. "'")
    end
  end
  return table.concat(parts, " ")
end

-- ---------------------------------------------------------------- agents

local STATE_ORDER = { blocked = 1, error = 2, working = 3, done = 4, idle = 5 }
local STATE_LABEL = { blocked = "Needs you", error = "Failed", working = "Working", done = "Done", idle = "Idle" }

local function call(session_id, block_id, method)
  return rex.call("block.method", { session_id = session_id, block_id = block_id, method = method, args = {} })
end

-- Methods on a session other than the caller's need the connection attached
-- to the whole server. Safe to repeat.
local function attachAll()
  pcall(rex.call, "session.attach_all", { event_scope = "session" })
end

-- Every pane on this server whose program reports a status: what the
-- Flightdeck adapter calls an agent.
local function agents()
  local out = {}
  attachAll()
  local sessions = rex.call("session.list") or {}
  for _, s in ipairs(list(sessions.sessions)) do
    local view = rex.call("session.view", { session_id = s.session_id }) or {}
    local windows = {}
    for _, w in ipairs(list(view.windows)) do windows[w.window_id] = w end
    local blocks = rex.call("session.list_blocks", { session_id = s.session_id }) or {}
    for _, b in ipairs(list(blocks.blocks)) do
      if b.creator_name == TERMINAL then
        local status = call(s.session_id, b.block_id, "program_status") or {}
        local root = nil
        for _, r in ipairs(list(status.records)) do
          if not r.id then root = r break end
          root = root or r
        end
        if root then
          local app = root.effective_app or root.app
          local w = windows[b.window_id] or {}
          table.insert(out, {
            session_id = s.session_id,
            session_label = s.label,
            window_id = b.window_id,
            window_label = w.label,
            block_id = b.block_id,
            harness = app and byApp[app] or nil,
            app = app,
            state = root.state,
            kind = root.kind,
            msg = root.msg,
            title = root.title,
            updated = isoKey(root.updated_at),
            cwd = pwdPath(call(s.session_id, b.block_id, "pwd")),
            focused = view.active_window_id == b.window_id and w.focused_block_id == b.block_id,
          })
        end
      end
    end
  end
  return out
end

local function agentName(a)
  if a.harness then return a.harness.short end
  return a.app or "Agent"
end

local function jump(a)
  local ok, err = rex.session.focus_block{ session_id = a.session_id, block_id = a.block_id }
  if not ok then error(err or "That pane is no longer open.") end
  rex.client.queue("session.select", { session_id = a.session_id, window_id = a.window_id })
  if a.state == "done" or a.state == "error" then seen[a.block_id .. "@" .. a.updated] = true end
  return { block_id = a.block_id }
end

local function sortByState(all)
  table.sort(all, function(x, y)
    local ox, oy = STATE_ORDER[x.state] or 9, STATE_ORDER[y.state] or 9
    if ox ~= oy then return ox < oy end
    -- Oldest wait first; newest work first otherwise.
    if x.state == "blocked" then return x.updated < y.updated end
    return x.updated > y.updated
  end)
  return all
end

-- The first item after the focused one, so repeating the action walks the list.
local function nextAfterFocused(items)
  for i, a in ipairs(items) do
    if a.focused then return items[(i % #items) + 1] end
  end
  return items[1]
end

local function nextWaiting(all)
  local waiting = {}
  for _, a in ipairs(all) do
    if a.state == "blocked" then table.insert(waiting, a) end
  end
  table.sort(waiting, function(x, y) return x.updated < y.updated end)
  if #waiting == 0 then return nil end
  return nextAfterFocused(waiting)
end

local function nextUnseen(all)
  local done = {}
  for _, a in ipairs(all) do
    if (a.state == "done" or a.state == "error") and not a.focused and not seen[a.block_id .. "@" .. a.updated] then
      table.insert(done, a)
    end
  end
  table.sort(done, function(x, y) return x.updated > y.updated end)
  return done[1]
end

-- ---------------------------------------------------------------- panels

-- Panels are Flightdeck's terminal programs (flightdeck panel <name>) in a
-- pane of their own. Rex has no other way for a plugin to draw in its window.
local ORBIT_LABEL = "Flightdeck Orbit"

local function activeWindow(view)
  for _, w in ipairs(list(view.windows)) do
    if w.window_id == view.active_window_id then return w end
  end
  return nil
end

local function labeledBlock(win, label)
  for _, layer in ipairs(list(win.layers)) do
    for _, b in ipairs(list(layer.blocks)) do
      if b.label == label then return b.block_id end
    end
  end
  return nil
end

-- What to split so a panel runs the full height of the tab: the tab's top
-- split, or its only pane.
local function tiledRoot(win)
  for _, layer in ipairs(list(win.layers)) do
    if layer.kind == "tiled" and type(layer.layout) == "table" then
      local split = layer.layout.split
      return (type(split) == "table" and split.split_id) or layer.layout.block_id
    end
  end
  return nil
end

-- forward declaration: runtime() is defined with the session helpers below.
local runtime

local function toggleOrbit(ctx)
  attachAll()
  local view, err = rex.call("session.view", { session_id = ctx.session_id })
  if not view then error(err or "Couldn't read this session.") end
  local win = activeWindow(view)
  if not win then error("There's no tab to open Orbit in.") end
  local open = labeledBlock(win, ORBIT_LABEL)
  if open then
    local _, cerr = rex.call("block.close", { session_id = ctx.session_id, block_id = open })
    if cerr then error(cerr) end
    return { closed = open }
  end
  local root, node = runtime()
  local cwd = ctx.block_id and pwdPath(rex.block.call(TERMINAL, "pwd", { block_id = ctx.block_id })) or nil
  local r, nerr = rex.session.new_split{
    session_id = ctx.session_id,
    anchor_id = tiledRoot(win),
    direction = "horizontal",
    side = "after",
    ratio = (opts.orbit and opts.orbit.ratio) or 0.7,
    focus = true,
    layout = rex.layout.block{
      flavor = SHELL_FLAVOR,
      label = ORBIT_LABEL,
      -- Started directly with the node that installed Flightdeck: no shell
      -- startup to wait for, and nothing in it can change which node runs.
      options = { command = { node, root .. "/bin/flightdeck", "panel", "orbit" }, shell = "none", cwd = cwd },
    },
  }
  if not r then error(nerr or "Couldn't open Orbit.") end
  return r
end

-- ---------------------------------------------------------------- sessions

local function installRecord()
  local text = readFile(home() .. "/.local/share/flightdeck/install.json")
  if not text then return {} end
  local ok, rec = pcall(rex.json.decode, text)
  return ok and type(rec) == "table" and rec or {}
end

runtime = function()
  local rec = installRecord()
  local root = opts.root or rec.root
  local node = opts.node or rec.node
  if not root then error("Run `node install.mjs --host rex --apply` in your Flightdeck checkout first.") end
  if not node then node = "node" end
  return root, node
end

local function indexSessions()
  local root, node = runtime()
  local r, err = rex.exec({ node, root .. "/core/sessions/indexer.mjs", "--limit", "2000" }, { timeout = 60 })
  if not r then error("Couldn't start node (" .. tostring(node) .. "): " .. tostring(err)) end
  if not r.ok then error("The session indexer failed: " .. (r.stderr ~= "" and r.stderr or ("exit " .. r.code))) end
  local ok, out = pcall(rex.json.decode, r.stdout)
  if not ok or type(out) ~= "table" then error("The session indexer printed something that isn't JSON.") end
  return out
end

-- Where a new agent tab goes: a session already working in that folder, else
-- one named after it, else a new one named after it.
local function targetSession(cwd)
  attachAll()
  local sessions = rex.call("session.list") or {}
  local name = basename(cwd)
  local byName = nil
  for _, s in ipairs(list(sessions.sessions)) do
    local blocks = rex.call("session.list_blocks", { session_id = s.session_id }) or {}
    for _, b in ipairs(list(blocks.blocks)) do
      if b.creator_name == TERMINAL and cwd and pwdPath(call(s.session_id, b.block_id, "pwd")) == cwd then
        return { session_id = s.session_id }
      end
    end
    if name and s.label == name then byName = byName or s.session_id end
  end
  if byName then return { session_id = byName } end
  return { create = name or "Flightdeck" }
end

-- Rex caps tab labels at 128 characters, and an untitled session's title is
-- its first prompt. Counted in UTF-8 characters so a cut never splits one.
local function shortLabel(text, max)
  if not text then return nil end
  max = max or 60
  local out, n = {}, 0
  for ch in tostring(text):gsub("%s+", " "):gmatch("[%z\1-\127\194-\244][\128-\191]*") do
    n = n + 1
    if n > max then return table.concat(out) .. "…" end
    out[n] = ch
  end
  return table.concat(out)
end

-- Agents start through the shell's interactive config too, which is where
-- nvm and many fish or zsh setups put npm-installed CLIs such as codex.
local function agentBlock(argv, cwd)
  return { flavor = SHELL_FLAVOR, options = { command = argv, cwd = cwd, interactive = argv ~= nil or nil } }
end

local function openTab(argv, cwd, label)
  label = shortLabel(label)
  local block = agentBlock(argv, cwd)
  local target = targetSession(cwd)
  local r, err
  if target.create then
    r, err = rex.call("session.create", {
      label = target.create,
      initial_windows = { { layout = { block = block }, window_label = label } },
    })
    if not r then error(err or "Couldn't create a session.") end
    local w = list(r.initial_windows)[1] or {}
    rex.client.queue("session.select", { session_id = r.session_id, window_id = w.window_id })
    return r
  end
  r, err = rex.session.new_window{ session_id = target.session_id, layout = rex.layout.block(block), window_label = label }
  if not r then error(err or "Couldn't open a tab.") end
  rex.client.queue("session.select", { session_id = target.session_id, window_id = r.window_id })
  return r
end

local function copy(text)
  local r = rex.exec({ "pbcopy" }, { stdin = text, timeout = 5 })
  if r and r.ok then return true end
  r = rex.exec({ "wl-copy" }, { stdin = text, timeout = 5 })
  if r and r.ok then return true end
  r = rex.exec({ "clip.exe" }, { stdin = text, timeout = 5 })
  return r and r.ok or false
end

local function sessionItems(index)
  local items = {}
  for _, s in ipairs(list(index.sessions)) do
    local h = byId[s.harness]
    if #items >= 2000 then break end
    local where = s.cwd and tilde(s.cwd) or "no folder"
    if s.cwd_missing then where = where .. " (gone)" end
    local bits = { h and h.short or s.harness, where }
    if s.model then table.insert(bits, s.model) end
    table.insert(items, {
      id = s.harness .. "|" .. s.id,
      title = s.title or s.prompt or s.id,
      subtitle = table.concat(bits, " · "),
      detail = ago(s.updated),
      icon = "clock",
    })
  end
  return items
end

local function findSession(index, key)
  for _, s in ipairs(list(index.sessions)) do
    if s.harness .. "|" .. s.id == key then return s end
  end
  return nil
end

-- ---------------------------------------------------------------- actions

local function defineActions()
  rex.action{
    name = "flightdeck_waiting",
    title = "Flightdeck: Next Waiting Agent",
    category = "Flightdeck",
    keywords = "inbox needs you blocked permission question approval attention",
    description = "Go to the agent that has waited longest for you. Repeat to walk through the rest, then finished work.",
    run = function()
      local all = agents()
      local a = nextWaiting(all) or nextUnseen(all)
      if not a then return { message = "No agent is waiting and nothing new has finished." } end
      return jump(a)
    end,
  }

  rex.action{
    name = "flightdeck_review",
    title = "Flightdeck: Review Finished Agent",
    category = "Flightdeck",
    keywords = "done completed review unseen finished",
    run = function()
      local a = nextUnseen(agents())
      if not a then return { message = "Nothing new has finished." } end
      return jump(a)
    end,
  }

  rex.action{
    name = "flightdeck_agents",
    title = "Flightdeck: Agents…",
    category = "Flightdeck",
    keywords = "board inbox status list running working",
    run = function()
      local all = sortByState(agents())
      if #all == 0 then return { message = "No agent in Rex reports its status yet." } end
      local items, byKey = {}, {}
      local icons = { blocked = "person", error = "tag", working = "terminal", done = "star", idle = "clock" }
      for _, a in ipairs(all) do
        byKey[a.block_id] = a
        local line = a.msg or a.title or ""
        if line == "" then line = agentName(a) end
        table.insert(items, {
          id = a.block_id,
          title = agentName(a) .. ": " .. line,
          subtitle = (a.session_label or "") .. " › " .. (a.window_label or "") .. "  ·  " .. tilde(a.cwd),
          detail = STATE_LABEL[a.state] or a.state,
          icon = icons[a.state] or "terminal",
        })
      end
      local chosen = rex.ui.pick{ title = "Agents", placeholder = "Filter by agent, folder or message", items = items }
      if chosen == nil then return end
      return jump(byKey[chosen])
    end,
  }

  rex.action{
    name = "flightdeck_sessions",
    title = "Flightdeck: Search Sessions…",
    category = "Flightdeck",
    keywords = "history resume fork claude codex opencode antigravity pi",
    run = function()
      local index = indexSessions()
      local key = rex.ui.pick{
        title = "Sessions",
        placeholder = "Search by title, project, model or harness",
        items = sessionItems(index),
      }
      if key == nil then return end
      local s = findSession(index, key)
      if not s then return end

      -- A session still running in a pane is a jump, not a second copy.
      for _, a in ipairs(agents()) do
        local resume = call(a.session_id, a.block_id, "program_resume_records") or {}
        for _, r in ipairs(list(resume.records)) do
          for _, word in ipairs(list(r.command)) do
            if word == s.id then return jump(a) end
          end
        end
      end

      local choices = {}
      local resume, fork = command(s, "resume"), command(s, "fork")
      if resume then table.insert(choices, { id = "resume", title = "Resume", subtitle = shellQuote(resume), icon = "terminal" }) end
      if fork then table.insert(choices, { id = "fork", title = "Fork", subtitle = "A new session from this one", icon = "branch" }) end
      if resume then table.insert(choices, { id = "copy", title = "Copy resume command", icon = "document" }) end
      if s.cwd and not s.cwd_missing then table.insert(choices, { id = "folder", title = "Open a shell in its folder", subtitle = tilde(s.cwd), icon = "folder" }) end
      if #choices == 0 then return { message = "This session can't be resumed from here." } end
      local what = rex.ui.pick{ title = s.title or s.id, items = choices }
      if what == nil then return end
      local cwd = (s.cwd and not s.cwd_missing) and s.cwd or home()
      if what == "resume" then return openTab(resume, cwd, s.title) end
      if what == "fork" then return openTab(fork, cwd, s.title) end
      if what == "copy" then
        local cmd = shellQuote(resume)
        if s.cwd then cmd = "cd " .. shellQuote({ s.cwd }) .. " && " .. cmd end
        return { copied = copy(cmd) }
      end
      if what == "folder" then return openTab(nil, s.cwd, basename(s.cwd)) end
    end,
  }

  rex.action{
    name = "flightdeck_new_agent",
    title = "Flightdeck: New Agent…",
    category = "Flightdeck",
    keywords = "start launch claude codex opencode antigravity pi",
    run = function(ctx)
      local cwd = ctx.block_id and pwdPath(rex.block.call(TERMINAL, "pwd", { block_id = ctx.block_id })) or home()
      local items = {}
      for _, h in ipairs(HARNESSES) do
        if h.bin then table.insert(items, { id = h.id, title = h.name, subtitle = h.bin, icon = "terminal" }) end
      end
      local id = rex.ui.pick{ title = "New agent in " .. tilde(cwd), items = items }
      if id == nil then return end
      local r, err = rex.session.new_window{
        session_id = ctx.session_id,
        layout = rex.layout.block(agentBlock({ byId[id].bin }, cwd)),
        window_label = byId[id].short,
      }
      if not r then error(err) end
      return r
    end,
  }
end

local function defineOrbit()
  rex.action{
    name = "flightdeck_orbit",
    title = "Flightdeck: Orbit",
    category = "Flightdeck",
    keywords = "panel sidebar agents sessions dock toggle",
    run = toggleOrbit,
  }
end

function M.setup(user)
  opts = user or {}
  defineActions()
  defineOrbit()
  local keys = opts.keys or {}
  if keys.waiting then rex.bind(keys.waiting, "flightdeck_waiting") end
  if keys.review then rex.bind(keys.review, "flightdeck_review") end
  if keys.agents then rex.bind(keys.agents, "flightdeck_agents") end
  if keys.sessions then rex.bind(keys.sessions, "flightdeck_sessions") end
  if keys.new_agent then rex.bind(keys.new_agent, "flightdeck_new_agent") end
  if keys.orbit then rex.bind(keys.orbit, "flightdeck_orbit") end
  return M
end

-- For tests run with `rex do`, which can't define palette actions.
M._internal = { configure = function(o) opts = o or {} end, toggleOrbit = toggleOrbit, tiledRoot = tiledRoot, labeledBlock = labeledBlock, shortLabel = shortLabel, agents = agents, nextWaiting = nextWaiting, nextUnseen = nextUnseen, command = command, shellQuote = shellQuote, pwdPath = pwdPath, sessionItems = sessionItems }

return M
