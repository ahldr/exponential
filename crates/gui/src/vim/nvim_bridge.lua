vim.o.modeline = false
vim.o.modelines = 0
vim.o.exrc = false
vim.o.secure = true
vim.o.swapfile = false
vim.o.undofile = false
vim.o.backup = false
vim.o.writebackup = false
vim.o.shada = ""
vim.o.shadafile = "NONE"
vim.o.maxmempattern = 2000
vim.o.shell = "/usr/bin/false"
vim.o.equalprg = ""
vim.o.formatprg = ""
vim.o.keywordprg = ""
vim.o.grepprg = ""
vim.o.makeprg = ""
vim.o.ignorecase = true
vim.o.smartcase = true
vim.o.wrapscan = true
vim.o.showcmd = true
vim.opt.shortmess:append("sWcCI")
vim.o.timeout = false
vim.o.wrap = false
vim.o.laststatus = 0
vim.o.showtabline = 0
vim.o.number = false
vim.o.relativenumber = false
vim.o.signcolumn = "no"

local blocked_normal_visual = {
  ":",
  "!",
  "Q",
  "gQ",
  "K",
  "gx",
  "gf",
  "gF",
  "<C-w>f",
  "<C-w>F",
  "<C-w>gf",
  "ZZ",
  "ZQ",
  "<C-z>",
  "q:",
  "q/",
  "q?",
}

local map_opts = { noremap = true, silent = true }
for _, lhs in ipairs(blocked_normal_visual) do
  vim.api.nvim_set_keymap("n", lhs, "<Nop>", map_opts)
  vim.api.nvim_set_keymap("x", lhs, "<Nop>", map_opts)
end

local blocked_expr_reg = {
  "<C-r>=",
  "<C-r><C-r>=",
  "<C-r><C-o>=",
  "<C-r><C-p>=",
}

for _, lhs in ipairs(blocked_expr_reg) do
  vim.api.nvim_set_keymap("i", lhs, "<Nop>", map_opts)
  vim.api.nvim_set_keymap("c", lhs, "<Nop>", map_opts)
end

vim.api.nvim_set_keymap("c", "<C-f>", "<Nop>", map_opts)
vim.api.nvim_set_keymap("i", "<C-o>", "<Nop>", map_opts)

vim.api.nvim_create_autocmd("CmdlineEnter", {
  callback = function()
    local cmdtype = vim.fn.getcmdtype()
    if cmdtype ~= "/" and cmdtype ~= "?" then
      vim.api.nvim_feedkeys("\003", "n", false)
    end
  end,
})

local nav_buf = vim.api.nvim_get_current_buf()
vim.api.nvim_set_option_value("buftype", "nofile", { buf = nav_buf })
vim.api.nvim_set_option_value("bufhidden", "hide", { buf = nav_buf })
vim.api.nvim_set_option_value("swapfile", false, { buf = nav_buf })
vim.api.nvim_set_option_value("modifiable", false, { buf = nav_buf })
vim.api.nvim_set_option_value("undolevels", -1, { buf = nav_buf })

local text_buf = vim.api.nvim_create_buf(false, true)
vim.api.nvim_set_option_value("buftype", "nofile", { buf = text_buf })
vim.api.nvim_set_option_value("bufhidden", "hide", { buf = text_buf })
vim.api.nvim_set_option_value("swapfile", false, { buf = text_buf })
vim.api.nvim_set_option_value("modifiable", true, { buf = text_buf })
vim.api.nvim_set_option_value("undolevels", 1000, { buf = text_buf })

local esc_normal = vim.api.nvim_replace_termcodes("<C-\\><C-n>", true, false, true)

local exp = {
  nav_buf = nav_buf,
  text_buf = text_buf,
  layout_kind = "linear",
  board_cols = {},
  outline_levels = {},
  preferred_row = nil,
  last_horiz_row = nil,
  pending_action = nil,
  pending_action_arg = nil,
}

local function exit_to_normal()
  local mode = vim.api.nvim_get_mode().mode
  if mode ~= "n" then
    vim.api.nvim_feedkeys(esc_normal, "nx", false)
  end
end

local function sanitize_single_line(text)
  if type(text) ~= "string" then
    return ""
  end
  local cleaned = text:gsub("[\r\n]", " ")
  return cleaned
end

local function clamp_line(buf, line_1based)
  local max_line = vim.api.nvim_buf_line_count(buf)
  if max_line < 1 then
    return 1
  end
  local line = line_1based or 1
  if line < 1 then
    return 1
  end
  if line > max_line then
    return max_line
  end
  return line
end

local function set_text_cursor(text, byte_col)
  local col = byte_col or 0
  if col < 0 then
    col = 0
  elseif col > #text then
    col = #text
  end
  vim.api.nvim_win_set_cursor(0, { 1, col })
end

function exp.queue_view_select(index)
  exp.pending_action = "select_view"
  exp.pending_action_arg = index
end

function exp.queue_view_cycle(delta)
  exp.pending_action = "cycle_view"
  exp.pending_action_arg = delta
end

local function move_board_horizontal(dir, count)
  local cur_row = vim.fn.line(".")
  local non_empty = {}
  local cur_pos = nil
  local cur_col = nil

  for _, col in ipairs(exp.board_cols) do
    local len = col.len or 0
    if len > 0 then
      non_empty[#non_empty + 1] = col
      local start_line = col.start or 1
      if cur_row >= start_line and cur_row < start_line + len then
        cur_pos = #non_empty
        cur_col = col
      end
    end
  end

  if cur_pos == nil or cur_col == nil then
    return
  end

  if exp.preferred_row == nil or exp.last_horiz_row ~= cur_row then
    exp.preferred_row = cur_row - cur_col.start
  end

  local target_pos = math.max(1, math.min(#non_empty, cur_pos + dir * count))
  local target_col = non_empty[target_pos]
  local target_row = target_col.start + math.min(exp.preferred_row, target_col.len - 1)
  exp.last_horiz_row = target_row
  vim.api.nvim_win_set_cursor(0, { target_row, 0 })
end

local function move_outline_horizontal(dir, count)
  local levels = exp.outline_levels
  if #levels == 0 then
    return
  end

  local cur = vim.fn.line(".")
  local original = cur

  if dir < 0 then
    for _ = 1, count do
      local cur_level = levels[cur]
      if cur_level == nil then
        break
      end
      local parent = nil
      for i = cur - 1, 1, -1 do
        if levels[i] < cur_level then
          parent = i
          break
        end
      end
      if parent == nil then
        break
      end
      cur = parent
    end
  elseif dir > 0 then
    for _ = 1, count do
      local cur_level = levels[cur]
      local next_level = levels[cur + 1]
      if cur_level == nil or next_level == nil or next_level <= cur_level then
        break
      end
      cur = cur + 1
    end
  end

  if cur ~= original then
    vim.api.nvim_win_set_cursor(0, { cur, 0 })
  end
end

function exp.move_horizontal(dir)
  local count = vim.v.count1
  if exp.layout_kind == "board" then
    move_board_horizontal(dir, count)
  elseif exp.layout_kind == "outline" then
    move_outline_horizontal(dir, count)
  end
end

function exp.sync_view(lines, layout_kind, meta, target_line_1based)
  exit_to_normal()
  if vim.api.nvim_get_current_buf() ~= nav_buf then
    vim.api.nvim_win_set_buf(0, nav_buf)
  end

  local buf_lines = (type(lines) == "table" and #lines > 0) and lines or { "" }
  vim.api.nvim_set_option_value("modifiable", true, { buf = nav_buf })
  vim.api.nvim_buf_set_lines(nav_buf, 0, -1, false, buf_lines)
  vim.api.nvim_set_option_value("modifiable", false, { buf = nav_buf })

  exp.layout_kind = layout_kind or "linear"
  exp.board_cols = (exp.layout_kind == "board" and type(meta) == "table") and meta or {}
  exp.outline_levels = (exp.layout_kind == "outline" and type(meta) == "table") and meta or {}
  exp.preferred_row = nil
  exp.last_horiz_row = nil
  exp.pending_action = nil
  exp.pending_action_arg = nil

  if target_line_1based ~= nil then
    vim.api.nvim_win_set_cursor(0, { clamp_line(nav_buf, target_line_1based), 0 })
  end
end

function exp.set_line(line_1based)
  if vim.api.nvim_get_current_buf() ~= nav_buf then
    return
  end
  vim.api.nvim_win_set_cursor(0, { clamp_line(nav_buf, line_1based), 0 })
  exp.preferred_row = nil
  exp.last_horiz_row = nil
end

function exp.search(pattern, backward)
  exit_to_normal()
  if vim.api.nvim_get_current_buf() ~= nav_buf then
    vim.api.nvim_win_set_buf(0, nav_buf)
  end
  if type(pattern) ~= "string" or pattern == "" then
    return { found = false, row = vim.fn.line("."), err = "" }
  end

  local ok, res = pcall(function()
    vim.fn.setreg("/", pattern)
    vim.v.searchforward = backward and 0 or 1
    local flags = backward and "bw" or "w"
    local found_row = vim.fn.search(pattern, flags)
    vim.v.searchforward = backward and 0 or 1
    return found_row
  end)

  if not ok then
    return { found = false, row = vim.fn.line("."), err = "Invalid pattern" }
  end

  exp.preferred_row = nil
  exp.last_horiz_row = nil
  return { found = (res > 0), row = vim.fn.line("."), err = "" }
end

function exp.set_search_pattern(pattern, backward)
  if type(pattern) ~= "string" or pattern == "" then
    return
  end
  pcall(function()
    vim.fn.setreg("/", pattern)
    vim.v.searchforward = backward and 0 or 1
  end)
end

function exp.enter_draft(text, byte_col)
  exit_to_normal()
  if vim.api.nvim_get_current_buf() ~= text_buf then
    vim.api.nvim_win_set_buf(0, text_buf)
  end

  local clean = sanitize_single_line(text)
  vim.api.nvim_set_option_value("undolevels", -1, { buf = text_buf })
  vim.api.nvim_buf_set_lines(text_buf, 0, -1, false, { clean })
  vim.api.nvim_set_option_value("undolevels", 1000, { buf = text_buf })
  set_text_cursor(clean, byte_col)
  exp.pending_action = nil
  exp.pending_action_arg = nil
end

function exp.sync_draft(text, byte_col)
  if vim.api.nvim_get_current_buf() ~= text_buf then
    vim.api.nvim_win_set_buf(0, text_buf)
  end

  local clean = sanitize_single_line(text)
  local current = vim.api.nvim_buf_get_lines(text_buf, 0, 1, false)[1] or ""
  local line_count = vim.api.nvim_buf_line_count(text_buf)
  if current ~= clean or line_count ~= 1 then
    vim.api.nvim_buf_set_lines(text_buf, 0, -1, false, { clean })
  end
  set_text_cursor(clean, byte_col)
end

function exp.exit_insert_draft(text, byte_col)
  exit_to_normal()
  exp.sync_draft(text, byte_col)
  return exp.read_state()
end

function exp.exit_draft(nav_line_1based)
  exit_to_normal()
  if vim.api.nvim_get_current_buf() ~= nav_buf then
    vim.api.nvim_win_set_buf(0, nav_buf)
  end

  if nav_line_1based ~= nil then
    vim.api.nvim_win_set_cursor(0, { clamp_line(nav_buf, nav_line_1based), 0 })
  end
  exp.preferred_row = nil
  exp.last_horiz_row = nil
  exp.pending_action = nil
  exp.pending_action_arg = nil
end

function exp.read_state()
  local mode = vim.api.nvim_get_mode().mode
  local cur_buf = vim.api.nvim_get_current_buf()
  local buf = (cur_buf == text_buf) and "text" or "nav"
  local row = vim.fn.line(".")
  local col = vim.fn.col(".")
  local vrow = vim.fn.line("v")
  local line = vim.api.nvim_get_current_line()
  local action = exp.pending_action or ""
  local action_arg = exp.pending_action_arg or 0
  exp.pending_action = nil
  exp.pending_action_arg = nil
  return {
    mode = mode,
    buf = buf,
    row = row,
    col = col,
    vrow = vrow,
    line = line,
    action = action,
    action_arg = action_arg,
  }
end

vim.api.nvim_buf_set_keymap(nav_buf, "n", "v", "V", map_opts)
vim.api.nvim_buf_set_keymap(nav_buf, "x", "v", "<Esc>", map_opts)

for i = 1, 9 do
  vim.api.nvim_buf_set_keymap(nav_buf, "n", "<Space>" .. i, "", {
    noremap = true,
    silent = true,
    callback = function()
      exp.queue_view_select(i - 1)
    end,
  })
end

vim.api.nvim_buf_set_keymap(nav_buf, "n", "gt", "", {
  noremap = true,
  silent = true,
  callback = function()
    if vim.v.count > 0 then
      exp.queue_view_select(vim.v.count - 1)
    else
      exp.queue_view_cycle(1)
    end
  end,
})

vim.api.nvim_buf_set_keymap(nav_buf, "n", "gT", "", {
  noremap = true,
  silent = true,
  callback = function()
    exp.queue_view_cycle(-vim.v.count1)
  end,
})

for _, mode in ipairs({ "n", "x" }) do
  vim.api.nvim_buf_set_keymap(nav_buf, mode, "h", "", {
    noremap = true,
    silent = true,
    callback = function()
      exp.move_horizontal(-1)
    end,
  })
  vim.api.nvim_buf_set_keymap(nav_buf, mode, "<Left>", "", {
    noremap = true,
    silent = true,
    callback = function()
      exp.move_horizontal(-1)
    end,
  })
  vim.api.nvim_buf_set_keymap(nav_buf, mode, "l", "", {
    noremap = true,
    silent = true,
    callback = function()
      exp.move_horizontal(1)
    end,
  })
  vim.api.nvim_buf_set_keymap(nav_buf, mode, "<Right>", "", {
    noremap = true,
    silent = true,
    callback = function()
      exp.move_horizontal(1)
    end,
  })
end

vim.api.nvim_create_autocmd("CursorMoved", {
  buffer = nav_buf,
  callback = function()
    if vim.fn.line(".") ~= exp.last_horiz_row then
      exp.preferred_row = nil
      exp.last_horiz_row = nil
    end
  end,
})

_G._exp = exp

local function sandbox_blocked()
  error("disabled in Exponential sandbox")
end

if os then
  os.execute = sandbox_blocked
end
if io then
  io.popen = sandbox_blocked
  io.open = sandbox_blocked
end
if vim.system then
  vim.system = sandbox_blocked
end
pcall(function()
  if vim.uv and vim.uv.spawn then
    vim.uv.spawn = sandbox_blocked
  end
end)
pcall(function()
  if vim.loop and vim.loop.spawn then
    vim.loop.spawn = sandbox_blocked
  end
end)

vim.o.rtp = ""
vim.o.packpath = ""
