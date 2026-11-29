-- radius-grant-lines.lua (test helper, not shipped)
-- Lists every "<type> Passive Skills in Radius also grant <mod>" line in the data of the PoB it
-- runs in (all item mod tables and all uniques) and, for each, whether PoB's own jewel function
-- for that line adds a mod on any passive. Everything comes from PoB: its data, its parser, its
-- jewel function. The calc worker's report of unsupported lines is checked against this.
--
-- Usage (cwd = PoB src/): luajit radius-grant-lines.lua
-- Output: one line on stdout, "@@RADIUS_LINES@@" followed by a JSON array of
--   { "line": "...", "calculated": true|false }.

package.path = "../runtime/lua/?.lua;../runtime/lua/?/init.lua;" .. package.path

local realStdout = io.stdout
print = function(...)
	local parts = {}
	for i = 1, select("#", ...) do
		parts[#parts + 1] = tostring((select(i, ...)))
	end
	io.stderr:write(table.concat(parts, "\t"), "\n")
end

dofile("HeadlessWrapper.lua")
local dkjson = require("dkjson")

local KEY = "passive skills in radius also grant"
-- The stand-in passives PoB runs radius jewel functions on (CalcSetup.lua, refreshJewelStatCache).
local NODES = { { type = "Normal" }, { type = "Normal", isAttribute = true }, { type = "Notable" } }

local seen, lines = {}, {}
local function collect(raw)
	-- Variant and other tags are not part of the line PoB parses.
	local text = raw:gsub("%b{}", "")
	if text:lower():find(KEY, 1, true) then
		-- Ranges resolved the way PoB's item parser applies them (Item.lua: applyRange(line, 1, ...)).
		local line = itemLib.applyRange(text, 1)
		if not seen[line] then
			seen[line] = true
			lines[#lines + 1] = line
		end
	end
end
for _, mods in pairs(data.itemMods) do
	for _, mod in pairs(mods) do
		for i = 1, #mod do
			if type(mod[i]) == "string" then
				collect(mod[i])
			end
		end
	end
end
for _, list in pairs(data.uniques) do
	for _, raw in ipairs(list) do
		for text in raw:gmatch("[^\n]+") do
			collect(text)
		end
	end
end
table.sort(lines)

local out = {}
for _, line in ipairs(lines) do
	local list, extra = modLib.parseMod(line)
	local calculated = false
	if list and not extra then
		for _, mod in ipairs(list) do
			if mod.name == "JewelFunc" then
				for _, node in ipairs(NODES) do
					local mods = new("ModList")
					mod.value.func(node, mods, { modSource = "Test:radius-grant-lines" })
					calculated = calculated or #mods > 0
				end
			end
		end
	end
	out[#out + 1] = { line = line, calculated = calculated }
end
realStdout:write("@@RADIUS_LINES@@", dkjson.encode(out), "\n")
realStdout:flush()
