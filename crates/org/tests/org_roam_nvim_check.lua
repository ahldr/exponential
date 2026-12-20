vim.opt.runtimepath:prepend(assert(vim.env.ROAM_NVIM_PLUGIN))
vim.opt.runtimepath:prepend(assert(vim.env.ROAM_NVIM_ORGMODE))
vim.treesitter.language.add("org", { path = assert(vim.env.ROAM_NVIM_PARSER) })

local database = require("org-roam.database"):new({
    db_path = assert(vim.env.ROAM_DB),
    directory = assert(vim.env.ROAM_VAULT),
    org_files = {},
})
local function check(db)
    local moved = assert(db:get("move-id"), "missing moved node")
    local child = assert(db:get("child-id"), "missing child node")
    local reference = assert(db:get("ref-id"), "missing reference node")
    local expected = vim.fs.joinpath(vim.env.ROAM_VAULT, vim.env.ROAM_MOVED_FILE)
    assert(moved.file == expected, vim.inspect(moved))
    assert(child.file == expected, vim.inspect(child))
    table.sort(moved.aliases)
    assert(vim.deep_equal(moved.aliases, { "Moved alias", "Other" }), vim.inspect(moved.aliases))
    assert(vim.deep_equal(db:find_by_index("alias", "Moved alias"), { "move-id" }))
    assert(moved.linked["ref-id"], vim.inspect(moved.linked))
    assert(child.linked["ref-id"], vim.inspect(child.linked))
    assert(reference.linked["move-id"], vim.inspect(reference.linked))
    assert(db:get_backlinks("move-id")["ref-id"], vim.inspect(db:get_backlinks("move-id")))
    assert(db:get_backlinks("ref-id")["move-id"], vim.inspect(db:get_backlinks("ref-id")))
    assert(db:get_backlinks("ref-id")["child-id"], vim.inspect(db:get_backlinks("ref-id")))
end

check(database:load({ force = true }):wait().database)
database:save({ force = true }):wait()
assert(database:delete_disk_cache():wait(), "database cache was not deleted")
local rebuilt = require("org-roam.database"):new({
    db_path = vim.env.ROAM_DB,
    directory = vim.env.ROAM_VAULT,
    org_files = {},
})
check(rebuilt:load({ force = true }):wait().database)
