-- worker.lua
-- Long-lived headless Path of Building (PoE2) worker for Astrolabe.
--
-- Boots PoB once through PoB's own HeadlessWrapper.lua and then answers
-- JSON-RPC 2.0 requests, one JSON object per line on stdin. Every response is
-- written as one line on stdout prefixed with RESPONSE_MARKER, because PoB
-- itself may write log lines to stdout. Everything PoB prints through print()
-- is redirected to stderr.
--
-- Usage (cwd must be PoB's src/ directory; the Node supervisor does this):
--   luajit worker.lua <workerLuaDir> <init.json>
--
-- init.json (written by the supervisor):
--   { "protocolVersion": 1, "dataReleaseId": "..." | null, "dataHash": "...",
--     "luaGc": { "pause": 150, "stepmul": 200 },
--     "profiles": { "<id>": { "hash": "...", "config": [ { "key": "...", "value": ... } ] } } }
--
-- The worker handles build XML only. Build codes are decoded and encoded by
-- the supervisor, because PoB's headless Inflate/Deflate are empty stubs.
-- Every number in a result is taken from PoB's own output; nothing here
-- calculates game values.

-- PoB 0.24 builds objects with new("Item"):Item(raw) and refuses constructor arguments;
-- PoB up to 0.23 takes them in new("Item", raw). Both are supported while the pin moves.
local function newItem(raw)
	local object = new("Item")
	if object.Item then
		return object:Item(raw)
	end
	return new("Item", raw)
end

local workerDir, initPath = ...
workerDir = workerDir or arg[1]
initPath = initPath or arg[2]

local RESPONSE_MARKER = "@@ASTROLABE_RPC@@"
local PROTOCOL_VERSION = 1

package.path = workerDir .. "/?.lua;../runtime/lua/?.lua;../runtime/lua/?/init.lua;" .. package.path

local realStdout = io.stdout
local stderr = io.stderr

-- PoB logs through print()/ConPrintf(). Send all of it to stderr and, while a
-- build is loading, also collect it as load warnings.
local capture = nil
local MAX_CAPTURED = 200
print = function(...)
	local parts = {}
	for i = 1, select("#", ...) do
		parts[#parts + 1] = tostring((select(i, ...)))
	end
	local line = table.concat(parts, "\t")
	stderr:write(line, "\n")
	if capture then
		if #capture < MAX_CAPTURED then
			capture[#capture + 1] = line
		elseif #capture == MAX_CAPTURED then
			capture[#capture + 1] = "(further Path of Building messages left out)"
		end
	end
end

local function writeLine(tbl, json)
	realStdout:write(RESPONSE_MARKER, json.encode(tbl), "\n")
	realStdout:flush()
end

local okJson, dkjson = pcall(require, "dkjson")
if not okJson then
	stderr:write("worker: cannot load dkjson: ", tostring(dkjson), "\n")
	os.exit(2)
end

local function readFile(path)
	local f, err = io.open(path, "rb")
	if not f then
		error("cannot read " .. tostring(path) .. ": " .. tostring(err))
	end
	local s = f:read("*a")
	f:close()
	return s
end

local init = dkjson.decode(readFile(initPath))
if type(init) ~= "table" or init.protocolVersion ~= PROTOCOL_VERSION then
	stderr:write("worker: init file missing or for another protocol version\n")
	os.exit(2)
end

-- Boot PoB. HeadlessWrapper defines the globals `build`, `launch`,
-- `loadBuildFromXML()` and `runCallback()`.
dofile("HeadlessWrapper.lua")
if build == nil then
	-- HeadlessWrapper returns early when PoB shows a startup error.
	writeLine({ jsonrpc = "2.0", id = dkjson.null, error = {
		code = -32000,
		message = "Path of Building failed to start",
		data = { kind = "worker_crashed", detail = tostring(launch and launch.promptMsg or "unknown startup error") },
	} }, dkjson)
	os.exit(3)
end

local sha2 = require("sha2")
-- Each build load leaves a lot of garbage; LuaJIT's default pause lets the
-- heap double before collecting (measured: ~900 MB per worker). The supervisor
-- passes a tighter setting from config/calc/pool.json.
if type(init.luaGc) == "table" then
	collectgarbage("setpause", init.luaGc.pause)
	collectgarbage("setstepmul", init.luaGc.stepmul)
end

-- Without a published data release (local development) the supervisor passes
-- no id; the worker then reports revision 0, which no published release uses.
local dataReleaseId = init.dataReleaseId
if type(dataReleaseId) ~= "string" then
	if type(latestTreeVersion) ~= "string" then
		writeLine({ jsonrpc = "2.0", id = dkjson.null, error = {
			code = -32000,
			message = "Path of Building declares no tree version",
			data = { kind = "worker_crashed", detail = "latestTreeVersion missing; cannot name the local data release" },
		} }, dkjson)
		os.exit(3)
	end
	dataReleaseId = "poe2-" .. latestTreeVersion:gsub("_", ".") .. "+r0"
end
local varList = LoadModule("Modules/ConfigOptions")
local varByName = {}
for _, varData in ipairs(varList) do
	if varData.var then
		varByName[varData.var] = varData
	end
end

-- ---------------------------------------------------------------- helpers

local RpcError = {}
RpcError.__index = RpcError

local CODES = {
	invalid_params = -32602,
	unknown_method = -32601,
}

local function fail(kind, message, detail)
	error(setmetatable({ kind = kind, message = message, detail = detail }, RpcError), 0)
end

local function isFiniteNumber(v)
	return type(v) == "number" and v == v and v ~= math.huge and v ~= -math.huge
end

local function utcNow()
	return os.date("!%Y-%m-%dT%H:%M:%SZ")
end

local function gameVersion()
	-- PoB declares the newest tree version it supports, e.g. "0_5".
	local v = latestTreeVersion
	if type(v) ~= "string" then
		return nil
	end
	return (v:gsub("_", "."))
end

local function takePrompt()
	local msg = launch.promptMsg
	launch.promptMsg = nil
	if msg then
		return (tostring(msg):gsub("%^x%x%x%x%x%x%x", ""):gsub("%^%d", ""))
	end
	return nil
end

-- ---------------------------------------------------------------- build state

-- Loaded build states by handle. States are immutable: the XML stored here
-- never changes after build.load.
local states = {}
local nextHandle = 1
-- What is currently loaded into PoB's single build object.
local current = nil -- { handle, profile, mainSkill }

local function checkBuildXml(xmlText)
	local dom, err = common.xml.ParseXML(xmlText)
	if err or type(dom) ~= "table" or type(dom[1]) ~= "table" then
		fail("build_load_failed", "Build XML is not valid XML", err and tostring(err) or "no root element")
	end
	local root = dom[1].elem
	if root == "PathOfBuilding" then
		fail("build_load_failed", "This is a Path of Exile 1 build. Only PoE2 builds are supported.")
	end
	if root ~= "PathOfBuilding2" then
		fail("build_load_failed", "Not a Path of Building (PoE2) build", "root element <" .. tostring(root) .. ">")
	end
	local hasBuild = false
	for _, node in ipairs(dom[1]) do
		if type(node) == "table" and node.elem == "Build" then
			hasBuild = true
		end
	end
	if not hasBuild then
		fail("build_load_failed", "Not a Path of Building (PoE2) build", "<Build> element missing")
	end
end

local function loadIntoPob(xmlText)
	current = nil
	takePrompt()
	capture = {}
	local ok, err = pcall(function()
		loadBuildFromXML(xmlText, "Astrolabe")
		-- second frame so all deferred recalculations have run
		runCallback("OnFrame")
	end)
	local captured = capture
	capture = nil
	if not ok then
		fail("build_load_failed", "Path of Building could not load the build", tostring(err))
	end
	local prompt = takePrompt()
	if prompt then
		fail("build_load_failed", "Path of Building could not load the build", prompt)
	end
	return captured
end

-- Checks one Config tab option against PoB's own option list
-- (Modules/ConfigOptions.lua) and returns a message when it does not fit.
local INTEGER_TYPES = { count = true, integer = true, countAllowZero = true }
local function configValueProblem(key, v, isOverride)
	local varData = varByName[key]
	if not varData then
		return "Path of Building has no config option " .. tostring(key)
	end
	local t = varData.type
	-- Free text (e.g. custom mods) would let any mod line into a calculation without a catalog id.
	if isOverride and t == "text" then
		return "config option " .. key .. " takes free text and cannot be overridden"
	end
	local valid
	if t == "check" then
		valid = type(v) == "boolean"
	elseif INTEGER_TYPES[t] then
		valid = type(v) == "number" and v == math.floor(v)
	elseif t == "float" then
		valid = type(v) == "number"
	elseif t == "list" then
		valid = false
		for _, item in ipairs(varData.list or {}) do
			if item.val == v then
				valid = true
			end
		end
	elseif t == "text" then
		valid = type(v) == "string"
	end
	if not valid then
		return "invalid value for config option " .. key .. " (" .. tostring(t) .. ")"
	end
	return nil
end

local function configInput()
	return build.configTab.configSets[build.configTab.activeConfigSetId].input
end

-- Keys of an overrides table in a fixed order, so applying and hashing do not depend on pairs().
local function sortedOverrides(overrides)
	local keys = {}
	for key in pairs(overrides or {}) do
		keys[#keys + 1] = key
	end
	table.sort(keys)
	return keys
end

-- Canonical text of the overrides; part of the calc id and of the load cache key.
-- Every part is length-prefixed, so no value can imitate another key, and
-- numbers keep all 17 significant digits.
local function overridesKey(overrides)
	local parts = {}
	for _, key in ipairs(sortedOverrides(overrides)) do
		local value = overrides[key]
		local text = type(value) == "number" and string.format("%.17g", value) or tostring(value)
		parts[#parts + 1] = string.format("%d:%s=%s:%d:%s", #key, key, type(value), #text, text)
	end
	return table.concat(parts, ";")
end

-- Applies the profile's options, then the player's overrides (which win).
local function applyProfile(profileId, overrides)
	local profile = init.profiles and init.profiles[profileId]
	if not profile then
		fail("invalid_params", "Unknown calc profile", profileId)
	end
	local keys = sortedOverrides(overrides)
	if #profile.config == 0 and #keys == 0 then
		return profile
	end
	local input = configInput()
	for _, entry in ipairs(profile.config) do
		local problem = configValueProblem(entry.key, entry.value)
		if problem then
			fail("invalid_params", "Calc profile does not fit Path of Building", profileId .. ": " .. problem)
		end
		input[entry.key] = entry.value
	end
	for _, key in ipairs(keys) do
		local problem = configValueProblem(key, overrides[key], true)
		if problem then
			fail("invalid_params", "Config override does not fit Path of Building", problem)
		end
		input[key] = overrides[key]
	end
	build.configTab:BuildModList()
	build.buildFlag = true
	return profile
end

-- Main skill = PoB's socket group label (the name in PoB's main skill
-- dropdown: the user's label or the group's active skills). calc.stats
-- reports the same label back, so a result's mainSkill can be passed in again.
local function groupLabel(group)
	return group and (group.displayLabel or group.label) or nil
end

local function selectMainSkill(mainSkill)
	if not mainSkill then
		return
	end
	local labels, matches = {}, {}
	for index, group in ipairs(build.skillsTab.socketGroupList) do
		local label = groupLabel(group)
		if label == mainSkill then
			matches[#matches + 1] = index
		end
		if label then
			labels[#labels + 1] = label
		end
	end
	if #matches == 0 then
		fail("invalid_params", "Main skill not found in the build", mainSkill .. "; available: " .. table.concat(labels, ", "))
	end
	if #matches > 1 then
		fail("invalid_params", "Main skill is ambiguous: several skill groups have this label", mainSkill)
	end
	build.mainSocketGroup = matches[1]
	build.buildFlag = true
end

local function getState(handle)
	local state = states[handle]
	if not state then
		fail("unknown_handle", "Unknown build handle", tostring(handle))
	end
	return state
end

-- A state restored by calc.evalTree has the stored build's numbers but not its saved form; what
-- saves or walks PoB's object (patches, reachability) must start from a fresh load.
local function ensureFresh()
	if current and current.restored then
		current = nil
	end
end

-- Loads a state into PoB with the given profile and main skill (nil = as saved).
local function ensureLoaded(handle, profileId, mainSkill, overrides)
	local state = getState(handle)
	local overridesText = overridesKey(overrides)
	-- A profile without options and no overrides leave the build exactly as loaded.
	if
		profileId
		and init.profiles[profileId]
		and #init.profiles[profileId].config == 0
		and overridesText == ""
	then
		profileId = nil
	end
	if
		current
		and current.handle == handle
		and current.profile == profileId
		and current.mainSkill == mainSkill
		and current.overrides == overridesText
	then
		return state
	end
	loadIntoPob(state.xml)
	local ok, err = pcall(function()
		if profileId then
			applyProfile(profileId, overrides)
		end
		selectMainSkill(mainSkill)
		runCallback("OnFrame")
	end)
	if not ok then
		error(err, 0)
	end
	local prompt = takePrompt()
	if prompt then
		fail("calc_failed", "Path of Building reported an error", prompt)
	end
	current = { handle = handle, profile = profileId, mainSkill = mainSkill, overrides = overridesText }
	return state
end

-- ---------------------------------------------------------------- results

local function currentMainSkill()
	return groupLabel(build.skillsTab.socketGroupList[build.mainSocketGroup])
end

local function stripColors(text)
	return (tostring(text):gsub("%^x%x%x%x%x%x%x", ""):gsub("%^%d", ""))
end

local MOD_LINE_LISTS = { "buffModLines", "enchantModLines", "runeModLines", "implicitModLines", "explicitModLines" }

-- PoB's ModParser (jewelOtherFuncs, "Time-Lost Jewels") reads "<Small|Notable> Passive Skills
-- in Radius also grant <mod>" as a jewel function (a JewelFunc mod): the line itself parses, so
-- PoB does not mark it red (no modLine.extra). The function parses <mod> only when it runs on a
-- passive in radius and silently adds nothing when that fails. PoB's own key, matched
-- lower-cased like its jewel function keys.
local RADIUS_GRANT_PATTERN = "^%w+ passive skills in radius also grant .*$"

-- The stand-in passives PoB itself runs radius jewel functions on to cache their mods
-- (CalcSetup.lua, refreshJewelStatCache): a small passive, an attribute passive, a notable.
local RADIUS_STAND_IN_NODES = {
	{ type = "Normal" },
	{ type = "Normal", isAttribute = true },
	{ type = "Notable" },
}

-- The mods PoB parsed for a mod line: its item parser's list, otherwise PoB's parser on the line
-- with the range applied as Item.lua's parser does.
local function parsedModsOf(modLine)
	if type(modLine.modList) == "table" then
		return modLine.modList
	end
	local line = itemLib.applyRange(modLine.line:gsub("\n", " "), 1, nil, modLine.corruptedRange)
	local list, extra = modLib.parseMod(line)
	return (not extra and list) or {}
end

-- True when a radius "also grant" line adds no mod on any stand-in passive: PoB drops it.
local function radiusGrantDropped(modLine)
	for _, mod in ipairs(parsedModsOf(modLine)) do
		if mod.name == "JewelFunc" and type(mod.value) == "table" and type(mod.value.func) == "function" then
			for _, node in ipairs(RADIUS_STAND_IN_NODES) do
				local out = new("ModList")
				mod.value.func(node, out, { modSource = "Astrolabe:radius-check" })
				if #out > 0 then
					return false
				end
			end
		end
	end
	-- No jewel function, or none that adds a mod: PoB applies nothing in radius.
	return true
end

-- True when PoB does not (or only partly) calculate an item's mod line: PoB marks it itself
-- (modLine.extra), or it is a radius "also grant" line whose jewel function adds nothing.
local function modLineUnsupported(item, modLine)
	if item.CheckModLineVariant and not item:CheckModLineVariant(modLine) then
		return false
	end
	if modLine.extra then
		return true
	end
	if type(modLine.line) ~= "string" or not modLine.line:gsub("\n", " "):lower():match(RADIUS_GRANT_PATTERN) then
		return false
	end
	return radiusGrantDropped(modLine)
end

-- Lines PoB does not (or only partly) calculate: the sorted lines, and the
-- same lines each with every item slot or passive that carries them.
local function collectUnsupported()
	local out, byLine = {}, {}
	local function add(line, source)
		if type(line) ~= "string" or line == "" then
			return
		end
		local entry = byLine[line]
		if not entry then
			entry = { line = line, sources = {}, seen = {} }
			byLine[line] = entry
			out[#out + 1] = line
		end
		local key = source.kind .. ":" .. (source.slot or source.nodeId)
		if not entry.seen[key] then
			entry.seen[key] = true
			entry.sources[#entry.sources + 1] = source
		end
	end
	-- Only items that PoB's own calculation applies count: its environment lists them by slot
	-- (itemList; flasks and charms in their own tables). That leaves out what PoB skips: the
	-- inactive weapon set, Ring 3 without its extra slot, a jewel in a socket whose passive is not
	-- allocated or whose parent item has too few sockets, and a jewel over its limit.
	local env = build.calcsTab and build.calcsTab.mainEnv
	if not env or not env.player or not env.player.itemList then
		fail("calc_failed", "Path of Building has no calculation environment to read the applied items from")
	end
	-- PoB 0.25 keeps the number of the active weapon set (1 to 3) in `weaponSet`; before that it was
	-- the flag `useSecondWeaponSet`
	local itemSet = build.itemsTab.activeItemSet
	local activeSet = itemSet and (itemSet.weaponSet or (itemSet.useSecondWeaponSet and 2)) or 1
	for slotName, slot in pairs(build.itemsTab.slots or {}) do
		-- PoB's own calculation takes the item of the slot, jewel sockets included.
		local item = slot.selItemId and slot.selItemId ~= 0 and build.itemsTab.items[slot.selItemId]
		-- With another weapon set active, PoB lists its slots (" Swap", " Set 3") under the main slot names.
		local listedAs = tostring(slotName)
		if slot.weaponSet and slot.weaponSet >= 2 and activeSet == slot.weaponSet then
			listedAs = listedAs:gsub(" Swap", ""):gsub(" Set 3", "")
		end
		local applied = false
		if item and (not slot.weaponSet or slot.weaponSet == activeSet) then
			applied = env.player.itemList[listedAs] == item or env.flasks[item] or env.charms[item]
			-- With the Necromantic Talisman keystone PoB takes the amulet out of itemList after the setup
			-- (CalcPerform) and applies its mods to the minions instead; the mods still apply, so their
			-- lines count. A weapon replaced by Energy Blade is not
			-- applied by PoB (a generated item takes its place), so it does not count.
			if not applied and env.talismanModList and slot.slotName == "Amulet" and item.type == "Amulet" then
				applied = true
			end
		end
		if applied then
			for _, listName in ipairs(MOD_LINE_LISTS) do
				for _, modLine in ipairs(item[listName] or {}) do
					if modLineUnsupported(item, modLine) then
						add(modLine.line, { kind = "item", slot = tostring(slotName) })
					end
				end
			end
		end
	end
	for id, node in pairs(build.spec and build.spec.allocNodes or {}) do
		-- Same rule as PoB's tree tooltip: a line is unsupported when PoB
		-- found no mods for it or only part of it.
		for i, line in ipairs(node.sd or {}) do
			local mod = node.mods and node.mods[i]
			if mod and (mod.extra or not mod.list) then
				add(line, { kind = "passive", nodeId = tostring(node.id or id) })
			end
		end
	end
	table.sort(out)
	local sourced = {}
	for i, line in ipairs(out) do
		local entry = byLine[line]
		table.sort(entry.sources, function(x, y)
			if x.kind ~= y.kind then
				return x.kind < y.kind
			end
			if x.kind == "passive" then
				local a, b = tonumber(x.nodeId), tonumber(y.nodeId)
				if a and b then
					return a < b
				end
				return x.nodeId < y.nodeId
			end
			return x.slot < y.slot
		end)
		sourced[i] = { line = line, sources = setmetatable(entry.sources, { __jsontype = "array" }) }
	end
	return out, sourced
end

local function collectStats(warnings)
	local stats = {}
	local nonFinite = {}
	local output = build.calcsTab.mainOutput
	if type(output) ~= "table" or next(output) == nil then
		fail("calc_failed", "Path of Building produced no output for this build")
	end
	for key, value in pairs(output) do
		if type(key) == "string" and type(value) == "number" then
			if isFiniteNumber(value) then
				stats[key] = value
			else
				nonFinite[#nonFinite + 1] = key .. "=" .. tostring(value)
			end
		end
	end
	-- A minion skill keeps its numbers (DPS, life, ...) in its own table, output.Minion
	-- (CalcPerform.lua), not in the top-level output; they are reported with the prefix "Minion"
	-- (MinionCombinedDPS, MinionTotalDPS, ...). Without a minion the stats are absent.
	if type(output.Minion) == "table" then
		for key, value in pairs(output.Minion) do
			if type(key) == "string" and type(value) == "number" then
				local name = "Minion" .. key
				if isFiniteNumber(value) then
					if stats[name] == nil then
						stats[name] = value
					elseif stats[name] ~= value then
						-- PoB's own top-level field of that name wins; the clash is made visible.
						warnings[#warnings + 1] = "Minion stat " .. name .. " clashes with a top-level PoB stat of the same name; the top-level value is kept"
					end
				else
					nonFinite[#nonFinite + 1] = "Minion" .. key .. "=" .. tostring(value)
				end
			end
		end
	end
	-- PoB sets ReqStr/ReqDex/ReqInt only when something asks for more than zero, but always
	-- sets the matching "<name>String" marker once the requirement block ran (CalcPerform.lua).
	-- Marker present and requirement absent means "no requirement", i.e. zero.
	for _, key in ipairs({ "ReqStr", "ReqDex", "ReqInt" }) do
		if stats[key] == nil and output[key .. "String"] == 0 then
			stats[key] = 0
		end
	end
	if #nonFinite > 0 then
		table.sort(nonFinite)
		warnings[#warnings + 1] = "Path of Building returned non-finite values (left out of stats): " .. table.concat(nonFinite, ", ")
	end
	return stats
end

local function buildWarnings()
	local out = {}
	local control = build.controls.warnings
	if not (control and type(control.lines) == "table") then
		fail("calc_failed", "Path of Building's warning list is missing", "build.controls.warnings.lines")
	end
	for _, line in pairs(control.lines) do
		out[#out + 1] = stripColors(line)
	end
	table.sort(out)
	return out
end

-- ---------------------------------------------------------------- methods

local function addState(xmlText)
	local handle = "w" .. nextHandle
	nextHandle = nextHandle + 1
	states[handle] = { xml = xmlText, inputHash = sha2.sha256(xmlText) }
	return handle
end

local methods = {}

methods["meta.version"] = function()
	local gv = gameVersion()
	if not gv then
		fail("calc_failed", "Path of Building declares no tree version")
	end
	return {
		protocolVersion = PROTOCOL_VERSION,
		pobVersion = tostring(launch.versionNumber),
		gameVersion = gv,
		dataReleaseId = dataReleaseId,
		dataHash = init.dataHash,
	}
end

methods["build.load"] = function(params)
	if params.format ~= "xml" then
		fail("invalid_params", "The worker only loads build XML; the supervisor decodes build codes", tostring(params.format))
	end
	local xmlText = params.payload
	if type(xmlText) ~= "string" or xmlText == "" then
		fail("invalid_params", "payload must be a non-empty string")
	end
	checkBuildXml(xmlText)
	local warnings = loadIntoPob(xmlText)
	local handle = addState(xmlText)
	current = { handle = handle }
	return { handle = handle, warnings = warnings }
end

methods["build.export"] = function(params)
	if params.format ~= "xml" then
		fail("invalid_params", "The worker only exports build XML; the supervisor encodes build codes", tostring(params.format))
	end
	if params.profile == nil then
		if params.overrides ~= nil or params.mainSkill ~= nil then
			fail("invalid_params", "overrides and mainSkill need a profile")
		end
		-- Exactly the XML the state's inputHash was taken from: exporting and
		-- loading it again gives the same inputHash and calcId.
		return { payload = getState(params.handle).xml }
	end
	if type(params.profile) ~= "string" then
		fail("invalid_params", "profile must be a string")
	end
	-- The build as calc.stats calculates it with this profile: the profile's and the
	-- player's Config tab options and the main skill are saved with the build, so
	-- PoB shows the same numbers when it opens the export as saved.
	ensureFresh()
	ensureLoaded(params.handle, params.profile, params.mainSkill, params.overrides)
	return { payload = build:SaveDB("Astrolabe") }
end

-- ---------------------------------------------------------------- patches
--
-- Each op uses the same PoB functions as the matching GUI control, so a
-- patched build is what a player would get by clicking. A failed op aborts
-- the whole patch; the stored state is never touched (states are immutable).

local MAX_LEVEL = 100 -- PoB's own level limit (Modules/Build.lua, characterLevel control)

local function nodeById(id)
	local node = build.spec.nodes[tonumber(id)]
	if not node then
		fail("invalid_params", "Passive node not in this tree version", tostring(id))
	end
	return node
end

-- Groups are addressed by their label, like the main skill. A label shared by
-- several groups is ambiguous and rejected instead of silently taking the first.
local function findGroup(groupKey)
	local found, foundGroup
	for index, group in ipairs(build.skillsTab.socketGroupList) do
		if (group.displayLabel or group.label) == groupKey then
			if found then
				fail("invalid_params", "Several skill groups have this label", groupKey)
			end
			found, foundGroup = index, group
		end
	end
	return found, foundGroup
end

-- The catalog names a gem by PoB's gameId, but PoB's gem table is keyed by its own
-- table key (they differ for most support gems), so look the gem up by gameId.
local gemsByGameId, gemsByGameIdSource
local function gemByGameId(gameId)
	if gemsByGameIdSource ~= build.data.gems then
		gemsByGameId, gemsByGameIdSource = {}, build.data.gems
		for _, gem in pairs(build.data.gems) do
			if gem.gameId then
				gemsByGameId[gem.gameId] = gem
			end
		end
	end
	return gemsByGameId[gameId]
end

local function gemInstance(spec, wantSupport)
	local gemData = gemByGameId(spec.gemId)
	if not gemData or not gemData.grantedEffect then
		fail("invalid_params", "Gem not in Path of Building's data", tostring(spec.gemId))
	end
	if (gemData.grantedEffect.support and true or false) ~= wantSupport then
		fail("invalid_params", wantSupport and "Gem is not a support gem" or "Gem is a support gem, not an active skill", spec.gemId)
	end
	return {
		gemId = gemData.id,
		skillId = gemData.grantedEffectId,
		nameSpec = gemData.nameSpec or gemData.name,
		level = spec.level,
		quality = spec.quality,
		enabled = true,
		enableGlobal1 = true,
		enableGlobal2 = false,
		count = 1,
		corruptLevel = 0,
		statSet = {},
		statSetCalcs = {},
		skillMinionSkillStatSetIndexLookup = {},
		skillMinionSkillStatSetIndexLookupCalcs = {},
	}
end

-- PoB calculates one stat set of a skill (e.g. the arrow hit or the burst of an arrow
-- skill), stored per granted effect; without an entry it takes the first. The index is
-- 1-based like PoB's statSets list and must name one of the gem's sets.
local function withStatSet(gem, gameId, index)
	local effect = build.data.gems[gem.gemId].grantedEffect
	local count = effect.statSets and #effect.statSets or 0
	if type(index) ~= "number" or index ~= math.floor(index) or index < 1 or index > count then
		fail("invalid_params", "Stat set not found for this skill", tostring(gameId) .. ": " .. tostring(index) .. " (the skill has " .. count .. ")")
	end
	-- The first set is PoB's default: no entry, so the state (and its hash) equals one without.
	if index > 1 then
		gem.statSet[effect.id] = index
		gem.statSetCalcs[effect.id] = index
	end
	return gem
end

local function itemSlot(slotName)
	local slot = build.itemsTab.slots[slotName]
	if not slot then
		fail("invalid_params", "Path of Building has no item slot with this name", tostring(slotName))
	end
	return slot
end

local patchOps = {}

patchOps.setLevel = function(op)
	if op.level > MAX_LEVEL then
		fail("invalid_params", "Level above Path of Building's maximum", tostring(op.level))
	end
	build.characterLevel = op.level
	build.characterLevelAutoMode = false
	build.controls.characterLevel:SetText(build.characterLevel)
	build.configTab:BuildModList()
end

patchOps.setClass = function(op, warnings)
	local classId = build.spec.tree.classNameMap[op.classId]
	if not classId then
		fail("invalid_params", "Class not in this tree version", tostring(op.classId))
	end
	if classId == build.spec.curClassId then
		return
	end
	if build.spec:CountAllocNodes() > 0 and not build.spec:IsClassConnected(classId) then
		warnings[#warnings + 1] = "Class change to " .. op.classId .. " left passives that do not connect to its start; Path of Building dropped them"
	end
	build.spec:SelectClass(classId)
end

patchOps.setAscendancy = function(op)
	for ascendId, ascend in pairs(build.spec.curClass.classes) do
		if ascend.internalId == op.ascendancyId then
			build.spec:SelectAscendClass(ascendId)
			return
		end
	end
	fail("invalid_params", "Ascendancy does not belong to the build's class", tostring(op.ascendancyId))
end

-- Several nodes in the shared tree that are exactly PoB's own path to the last of them get one
-- AllocNode call for that node instead of one per node. AllocNode marks every node of the path
-- the way it marks a single node (allocation mode, attribute choice) and then rebuilds all paths
-- of the tree; one node after the other ends in the same state with one rebuild per node, which
-- is what made patches of many nodes slow. Anything that AllocNode treats differently for a
-- target than for a node on its path (multiple choice options, intuitive-leap-like nodes, a path
-- that starts in a weapon set) keeps the one-by-one way. Returns false when it did nothing.
-- What a patch may change in the tree. A deallocateNodes op also drops what hangs only on the
-- removed nodes (PoB's DeallocNode, see the README), so other passives may go missing; but a
-- passive the patch allocates must end allocated, and no passive may come in that the patch does
-- not name: AllocNode gives a node that does not hang on the tree a path of its own, and a later
-- deallocation can drop a node an earlier op allocated. `nil` when the patch changes class or
-- ascendancy (PoB then drops passives on purpose; setClass reports that itself).
local TREE_INTENT_SKIP = { setClass = true, setAscendancy = true }

local function allocatedPassives()
	local set = {}
	for id, node in pairs(build.spec.allocNodes) do
		if node.type ~= "ClassStart" and node.type ~= "AscendClassStart" and not (node.isGrantedPassive and node.isFreeAllocate) then
			set[tostring(id)] = true
		end
	end
	return set
end

local function intendedPassives(before, ops)
	local may, must = {}, {}
	for id in pairs(before) do
		may[id] = true
	end
	for _, op in ipairs(ops) do
		if TREE_INTENT_SKIP[op.op] then
			return nil
		elseif op.op == "deallocateNodes" then
			for _, id in ipairs(op.nodeIds or {}) do
				may[tostring(id)] = nil
				must[tostring(id)] = nil
			end
		elseif op.op == "allocateNodes" then
			for _, id in ipairs(op.nodeIds or {}) do
				may[tostring(id)] = true
				must[tostring(id)] = true
			end
		end
	end
	return { may = may, must = must }
end

-- Adds a warning when PoB's tree after the patch is not one the patch asked for (see above).
local function checkTreeIntent(intended, warnings)
	if not intended then
		return
	end
	local actual = allocatedPassives()
	local extra, missing = {}, {}
	for id in pairs(actual) do
		if not intended.may[id] then
			extra[#extra + 1] = id
		end
	end
	for id in pairs(intended.must) do
		if not actual[id] then
			missing[#missing + 1] = id
		end
	end
	if #extra == 0 and #missing == 0 then
		return
	end
	table.sort(extra)
	table.sort(missing)
	warnings[#warnings + 1] = "Path of Building's passive tree differs from the patch: allocated without being asked [" .. table.concat(extra, ",") .. "], asked for but not allocated [" .. table.concat(missing, ",") .. "]"
end

local pathsAllocatedAtOnce = 0 -- measurement only (calc.evalTree timing)

local function allocatePathAtOnce(spec, nodeIds)
	if #nodeIds < 2 or spec.allocMode ~= 0 then
		return false
	end
	local last = build.spec.nodes[tonumber(nodeIds[#nodeIds])]
	if not last or last.alloc or type(last.path) ~= "table" or #last.path ~= #nodeIds then
		return false
	end
	if last.pathRoot and (last.pathRoot.allocMode or 0) ~= 0 then
		return false
	end
	local wanted = {}
	for _, id in ipairs(nodeIds) do
		local node = build.spec.nodes[tonumber(id)]
		if not node or node.alloc or wanted[node] then
			return false
		end
		wanted[node] = true
	end
	for _, node in ipairs(last.path) do
		if not wanted[node] or node.isMultipleChoiceOption or #node.intuitiveLeapLikesAffecting > 0 then
			return false
		end
	end
	spec:AllocNode(last)
	for node in pairs(wanted) do
		if not node.alloc or (node.allocMode or 0) ~= 0 then
			-- PoB did not take the path as planned: the patch state is unknown, stop here.
			fail("calc_failed", "Path of Building did not allocate the path as planned", tostring(node.id))
		end
	end
	pathsAllocatedAtOnce = pathsAllocatedAtOnce + 1
	return true
end

patchOps.allocateNodes = function(op, warnings)
	local spec = build.spec
	-- PoB knows the weapon sets 1 and 2 (PassiveSpec allocMode), since 0.25 also 3; 0 is the shared tree.
	local lastSet = baseWeaponSlotName and 3 or 2
	if op.weaponSet ~= nil and (op.weaponSet < 0 or op.weaponSet > lastSet or op.weaponSet % 1 ~= 0) then
		fail("invalid_params", "Path of Building only knows weapon sets 1 to " .. lastSet, tostring(op.weaponSet))
	end
	spec.allocMode = op.weaponSet or 0
	if allocatePathAtOnce(spec, op.nodeIds) then
		return
	end
	-- In the shared tree the nodes are taken in an order PoB can allocate one by one: the next one
	-- is the first in the list that sits next to the tree (PoB's path to it is the node itself).
	-- A node taken too early would get a path of PoB's own, i.e. passives nobody asked for.
	local pending = {}
	for i, id in ipairs(op.nodeIds) do
		pending[i] = id
	end
	while #pending > 0 do
		local pick = 1
		if spec.allocMode == 0 then
			for i, candidate in ipairs(pending) do
				local n = nodeById(candidate)
				if n.alloc or (type(n.path) == "table" and #n.path <= 1) then
					pick = i
					break
				end
			end
		end
		local id = table.remove(pending, pick)
		local node = nodeById(id)
		if node.alloc then
			-- Already allocated: PoB keeps the node as it is (keystones, ascendancy
			-- and sockets are always set-less), so say so instead of doing nothing.
			if (node.allocMode or 0) ~= spec.allocMode then
				warnings[#warnings + 1] = "Passive node " .. tostring(id) .. " was already allocated in another weapon set or none; left unchanged"
			end
		else
			spec:AllocNode(node)
			if not node.alloc then
				spec.allocMode = 0
				fail("invalid_params", "Passive node cannot be connected to the tree", tostring(id))
			end
			if (node.allocMode or 0) ~= spec.allocMode then
				warnings[#warnings + 1] = "Passive node " .. tostring(id) .. " cannot belong to a weapon set (keystone, socket or ascendancy); allocated without one"
			end
		end
	end
	spec.allocMode = 0
end

-- The option names of an attribute passive ("+5 to any Attribute") in the tree data, which is also
-- how PoB saves the choice (PassiveSpec:Save, AttributeOverride). The option index is looked up by
-- name in the node's own options, never assumed.
local ATTRIBUTE_OPTION_NAMES = { str = "Strength", dex = "Dexterity", int = "Intelligence" }

-- Sets the attribute of an allocated attribute passive. A node without a setAttribute op keeps
-- what AllocNode gave it (PoB's default, Strength). The spec is rebuilt afterwards, so the node
-- carries the chosen option's stats (PassiveSpec:BuildAllDependsAndPaths applies hashOverrides).
patchOps.setAttribute = function(op)
	local name = ATTRIBUTE_OPTION_NAMES[op.attribute]
	if not name then
		fail("invalid_params", "Unknown attribute", tostring(op.attribute))
	end
	local node = nodeById(op.nodeId)
	if not node.isAttribute then
		fail("invalid_params", "Passive node is not an attribute passive", tostring(op.nodeId))
	end
	if not node.alloc then
		fail("invalid_params", "Attribute passive is not allocated", tostring(op.nodeId))
	end
	local index
	for i, option in ipairs(node.options or {}) do
		if option.name == name then
			index = i
			break
		end
	end
	if not index then
		fail("invalid_params", "Attribute passive has no option " .. name, tostring(op.nodeId))
	end
	build.spec:SwitchAttributeNode(node.id, index)
	build.spec:BuildAllDependsAndPaths()
end

patchOps.deallocateNodes = function(op)
	for _, id in ipairs(op.nodeIds) do
		local node = nodeById(id)
		if node.alloc then
			build.spec:DeallocNode(node)
		end
	end
end

patchOps.setSkill = function(op)
	if op.weaponSet ~= nil then
		fail("invalid_params", "weaponSet for skill groups is not supported by Path of Building", op.groupKey)
	end
	local gems = { gemInstance(op, false) }
	if op.statSet ~= nil then
		gems[1] = withStatSet(gems[1], op.gemId, op.statSet)
	end
	for _, support in ipairs(op.supports) do
		gems[#gems + 1] = gemInstance(support, true)
	end
	local group = {
		enabled = true,
		label = op.groupKey,
		mainActiveSkill = 1,
		mainActiveSkillCalcs = 1,
		gemList = gems,
	}
	build.skillsTab:ProcessSocketGroup(group)
	local index, old = findGroup(op.groupKey)
	if index then
		if old.source then
			fail("invalid_params", "This skill group is created by an equipped item and cannot be replaced", op.groupKey)
		end
		build.skillsTab.socketGroupList[index] = group
	else
		table.insert(build.skillsTab.socketGroupList, group)
	end
end

patchOps.removeSkill = function(op)
	local index = findGroup(op.groupKey)
	if not index then
		fail("invalid_params", "No skill group with this key", op.groupKey)
	end
	local list = build.skillsTab.socketGroupList
	if list[index].source then
		fail("invalid_params", "This skill group is created by an equipped item and cannot be removed", op.groupKey)
	end
	table.remove(list, index)
	-- Same bookkeeping as PoB's skill list control when a group is deleted.
	if build.mainSocketGroup > index then
		build.mainSocketGroup = build.mainSocketGroup - 1
	end
	local input = build.calcsTab.input
	if input.skill_number and input.skill_number > index then
		input.skill_number = input.skill_number - 1
	end
	if build.mainSocketGroup > #list then
		build.mainSocketGroup = math.max(1, #list)
	end
end

patchOps.setItem = function(op)
	local slot = itemSlot(op.slot)
	local item = newItem(op.itemText)
	if not item.base then
		fail("invalid_params", "Path of Building could not read the item text", op.slot)
	end
	if not build.itemsTab:IsItemValidForSlot(item, op.slot) then
		fail("invalid_params", "Item does not fit this slot", op.slot .. ": " .. tostring(item.baseName))
	end
	build.itemsTab:AddItem(item, true)
	slot:SetSelItemId(item.id)
	build.itemsTab:PopulateSlots()
end

patchOps.removeItem = function(op)
	itemSlot(op.slot):SetSelItemId(0)
	build.itemsTab:PopulateSlots()
end

patchOps.setConfig = function(op)
	local problem = configValueProblem(op.key, op.value)
	if problem then
		fail("invalid_params", problem)
	end
	configInput()[op.key] = op.value
	build.configTab:BuildModList()
end

methods["build.applyPatch"] = function(params)
	if type(params.ops) ~= "table" or #params.ops == 0 then
		fail("invalid_params", "ops must be a non-empty list")
	end
	ensureFresh()
	ensureLoaded(params.handle, nil, nil)
	-- From here on PoB holds a changed build; any failure must not leave it
	-- marked as the stored state.
	current = nil
	local warnings = {}
	local intended = intendedPassives(allocatedPassives(), params.ops)
	for i, op in ipairs(params.ops) do
		local where = "op " .. i .. " (" .. tostring(op.op) .. ")"
		local apply = patchOps[op.op]
		if not apply then
			fail("invalid_params", "Unknown patch op", where)
		end
		local ok, err = pcall(apply, op, warnings)
		if not ok then
			if getmetatable(err) ~= RpcError then
				err = setmetatable({ kind = "calc_failed", message = "Path of Building raised an error", detail = debug.traceback(tostring(err), 2) }, RpcError)
			end
			err.detail = where .. (err.detail and ": " .. err.detail or "")
			error(err, 0)
		end
	end
	checkTreeIntent(intended, warnings)
	build.buildFlag = true
	runCallback("OnFrame")
	local prompt = takePrompt()
	if prompt then
		fail("calc_failed", "Path of Building reported an error after the patch", prompt)
	end
	local handle = addState(build:SaveDB("Astrolabe"))
	-- PoB now holds the patched object, but numbers must belong to the stored
	-- XML (the hash). Leaving current unset makes the next calc load that XML,
	-- so memory state and export/reload can never differ.
	current = nil
	return { handle = handle, warnings = setmetatable(warnings, { __jsontype = "array" }) }
end

-- Worker-internal (not part of the contract): a fresh build of one class as
-- Path of Building creates it (empty tree, no items, no skills), exported as
-- XML. The supervisor offers it as the starting point for BuildState diffs.
methods["build.template"] = function(params)
	if type(params.classId) ~= "string" then
		fail("invalid_params", "classId is required")
	end
	current = nil
	takePrompt()
	local ok, err = pcall(function()
		newBuild() -- runs its own frame
	end)
	if not ok then
		fail("calc_failed", "Path of Building could not start a new build", tostring(err))
	end
	local classId = build.spec.tree.classNameMap[params.classId]
	if not classId then
		fail("invalid_params", "Class not in this tree version", params.classId)
	end
	build.spec:SelectClass(classId)
	-- A new build levels with its passive points (auto mode); the state says
	-- level 1, so pin it, as the setLevel patch op does.
	build.characterLevel = 1
	build.characterLevelAutoMode = false
	build.controls.characterLevel:SetText(build.characterLevel)
	build.configTab:BuildModList()
	build.buildFlag = true
	runCallback("OnFrame")
	local prompt = takePrompt()
	if prompt then
		fail("calc_failed", "Path of Building reported an error for the new build", prompt)
	end
	local xmlText = build:SaveDB("Astrolabe")
	current = nil
	return { payload = xmlText }
end

-- Worker-internal (not part of the contract): the passives PoB can connect to
-- the current tree, with the number of unallocated nodes on the shortest path
-- (the node itself included). The supervisor builds calc.nodePower on it.
methods["tree.reachable"] = function(params)
	ensureFresh()
	ensureLoaded(params.handle, nil, nil)
	local out = {}
	for id, node in pairs(build.spec.nodes) do
		if not node.alloc and node.path and node.type ~= "ClassStart" and node.type ~= "AscendClassStart" then
			-- Nodes in the radius of a jewel that allows unconnected allocation
			-- are allocated alone (PassiveSpec:AllocNode), the path is not.
			-- `path` is what allocating the node really allocates: the unallocated nodes of PoB's path,
			-- nearest to the tree first and the node itself last, so a caller can ask for exactly
			-- that tree (the patch check rejects passives a patch does not name).
			local path = {}
			if #node.intuitiveLeapLikesAffecting > 0 then
				path[1] = node
			else
				local hasSelf = false
				for _, pathNode in ipairs(node.path) do
					if not pathNode.alloc then
						path[#path + 1] = pathNode
						hasSelf = hasSelf or pathNode == node
					end
				end
				if not hasSelf then
					path[#path + 1] = node
				end
				table.sort(path, function(x, y)
					if x == node then
						return false
					elseif y == node then
						return true
					end
					return (x.pathDist or 0) < (y.pathDist or 0)
				end)
			end
			if #path > 0 then
				local ids = {}
				for i, pathNode in ipairs(path) do
					ids[i] = tostring(pathNode.id)
				end
				out[#out + 1] = {
					nodeId = tostring(id),
					pathCost = #path,
					path = setmetatable(ids, { __jsontype = "array" }),
				}
			end
		end
	end
	table.sort(out, function(x, y)
		return tonumber(x.nodeId) < tonumber(y.nodeId)
	end)
	return { nodes = setmetatable(out, { __jsontype = "array" }) }
end

-- ---------------------------------------------------------------- tree editor

-- Class, ascendancy, level and allocated passives of a loaded build, as PoB holds them. The
-- attribute of a "+5 to any Attribute" passive is PoB's override of the node (what PoB saves as
-- AttributeOverride); a node without one keeps PoB's default and is reported without a choice.
local ATTRIBUTE_BY_OPTION_NAME = { Strength = "str", Dexterity = "dex", Intelligence = "int" }

methods["build.describeTree"] = function(params)
	ensureFresh()
	ensureLoaded(params.handle, nil, nil)
	local spec = build.spec
	local allocated, ascendancy = {}, {}
	for id, node in pairs(spec.allocNodes) do
		if node.type ~= "ClassStart" and node.type ~= "AscendClassStart" and not (node.isGrantedPassive and node.isFreeAllocate) then
			if node.ascendancyName then
				ascendancy[#ascendancy + 1] = tostring(id)
			else
				local entry = { nodeId = tostring(id), weaponSet = node.allocMode or 0 }
				local override = spec.hashOverrides and spec.hashOverrides[id]
				if node.isAttribute and override then
					entry.attribute = ATTRIBUTE_BY_OPTION_NAME[override.dn]
				end
				allocated[#allocated + 1] = entry
			end
		end
	end
	table.sort(allocated, function(x, y)
		return tonumber(x.nodeId) < tonumber(y.nodeId)
	end)
	table.sort(ascendancy, function(x, y)
		return tonumber(x) < tonumber(y)
	end)
	local out = {
		classId = spec.curClassName,
		level = build.characterLevel,
		tree = {
			allocated = setmetatable(allocated, { __jsontype = "array" }),
			ascendancy = setmetatable(ascendancy, { __jsontype = "array" }),
		},
	}
	if spec.curAscendClassId and spec.curAscendClassId ~= 0 and spec.curAscendClass then
		out.ascendancy = { id = spec.curAscendClass.internalId, name = spec.curAscendClass.name }
	end
	return out
end

-- A metric of a PoB output table: the top-level number, else the minion's number for a "Minion"
-- name (as collectStats reports minion stats). nil when PoB has no finite number for it.
local function outputMetric(output, metric)
	local value = output[metric]
	if type(value) ~= "number" and type(output.Minion) == "table" and metric:sub(1, 6) == "Minion" then
		value = output.Minion[metric:sub(7)]
	end
	if type(value) == "number" and isFiniteNumber(value) then
		return value
	end
	return nil
end

-- PoB keeps a passive locked while an ascendancy passive it is unlocked by is not allocated
-- (CalcsTab:PowerBuilder leaves such passives out of its report).
local function lockedByAscendancy(node)
	if not node.unlockConstraint then
		return false
	end
	for _, unlockNodeId in ipairs(node.unlockConstraint.nodes) do
		local unlockNode = build.spec.nodes[unlockNodeId]
		if unlockNode and unlockNode.ascendancyName and not unlockNode.alloc then
			return true
		end
	end
	return false
end

-- PoB's power report (CalcsTab:PowerBuilder) for the passives of the main tree and of the build's
-- own ascendancy: each passive alone added (or, allocated, taken out) in PoB's calculator, offence
-- and defence by PoB's CalculateCombinedOffDefStat, plus the change of each asked metric. Passives
-- with the same stats (PoB's modKey) share one calculation, as in PoB.
methods["calc.treePower"] = function(params)
	local profile = params.profile
	if type(profile) ~= "string" then
		fail("invalid_params", "profile is required")
	end
	if type(params.metrics) ~= "table" or #params.metrics == 0 then
		fail("invalid_params", "metrics must be a non-empty list")
	end
	-- the walk reads PoB's paths, which only a freshly loaded build has (see ensureFresh)
	ensureFresh()
	local base = methods["calc.stats"]({
		handle = params.handle, profile = profile, mainSkill = params.mainSkill, overrides = params.overrides,
	})
	local calcsTab = build.calcsTab
	local calcFunc, calcBase = calcsTab:GetMiscCalculator()
	if type(calcFunc) ~= "function" or type(calcBase) ~= "table" then
		fail("calc_failed", "Path of Building's calculator is not ready for this build")
	end
	local baseValues = {}
	for _, metric in ipairs(params.metrics) do
		if base.stats[metric] == nil then
			fail("invalid_params", "Metric not in the base calculation", tostring(metric))
		end
		local value = outputMetric(calcBase, metric)
		if value == nil then
			fail("calc_failed", "Path of Building's calculator has no value for this metric", tostring(metric))
		end
		baseValues[metric] = value
	end
	-- the damage PoB's offence power is relative to (CalculateCombinedOffDefStat)
	local baseDamage = (calcBase.CombinedDPS or 0) + (type(calcBase.Minion) == "table" and calcBase.Minion.CombinedDPS or 0)
	local spec = build.spec
	local ascendancyName = spec.curAscendClassId and spec.curAscendClassId ~= 0 and spec.curAscendClass and spec.curAscendClass.name or nil
	local granted = calcsTab.mainEnv and calcsTab.mainEnv.grantedPassives or {}
	local cache = {}
	local function measure(key, override)
		local hit = cache[key]
		if hit then
			return hit
		end
		local output = calcFunc(override, false)
		local offence, defence = calcsTab:CalculateCombinedOffDefStat(output, calcBase)
		-- PoB divides by the build's damage: without damage the relative change has no value
		if baseDamage == 0 and not isFiniteNumber(offence) then
			offence = nil
		end
		if (offence ~= nil and not isFiniteNumber(offence)) or not isFiniteNumber(defence) then
			fail("calc_failed", "Path of Building's power report gave no finite value", key)
		end
		local deltas = {}
		for metric, before in pairs(baseValues) do
			local after = outputMetric(output, metric)
			if after == nil then
				fail("calc_failed", "Path of Building's calculator lost a metric for a passive", tostring(metric) .. " (" .. key .. ")")
			end
			if after ~= before then
				deltas[metric] = after - before
			end
		end
		hit = { offence = offence, defence = defence, deltas = deltas }
		cache[key] = hit
		return hit
	end
	local nodes = {}
	local maxOffence, maxDefence = 0, 0
	for id, node in pairs(spec.nodes) do
		local eligible = node.modKey and node.modKey ~= ""
			and not granted[id]
			and node.type ~= "ClassStart" and node.type ~= "AscendClassStart"
			and not (node.isGrantedPassive and node.isFreeAllocate)
			and (not node.ascendancyName or node.ascendancyName == ascendancyName)
			and not lockedByAscendancy(node)
		if eligible then
			local entry = { nodeId = tostring(id) }
			local measured
			if node.alloc then
				entry.change = "remove"
				measured = measure(node.modKey .. "_remove", { removeNodes = { [node] = true } })
			else
				entry.change = "allocate"
				measured = measure(node.modKey, { addNodes = { [node] = true } })
				-- PoB's distance, with a radius jewel that lets the node be taken on its own
				local dist = node.pathDist or 1000
				for _, leap in ipairs(node.intuitiveLeapLikesAffecting or {}) do
					if leap.alloc then
						dist = math.max(math.min(leap.pathDist or 1000, dist), 1)
					end
				end
				if node.path and dist < 1000 then
					entry.distance = dist
					if not node.ascendancyName then
						maxOffence = math.max(maxOffence, measured.offence or 0)
						maxDefence = math.max(maxDefence, measured.defence)
					end
				end
			end
			entry.offence = measured.offence
			entry.defence = measured.defence
			entry.deltas = setmetatable(copyTable(measured.deltas), { __jsontype = "object" })
			nodes[#nodes + 1] = entry
		end
	end
	table.sort(nodes, function(x, y)
		return tonumber(x.nodeId) < tonumber(y.nodeId)
	end)
	return {
		base = base,
		max = { offence = maxOffence, defence = maxDefence },
		nodes = setmetatable(nodes, { __jsontype = "array" }),
	}
end

local function asRpcError(err)
	if getmetatable(err) == RpcError then
		return err
	end
	return setmetatable({ kind = "calc_failed", message = "Path of Building raised an error", detail = tostring(err) }, RpcError)
end

-- Lines of an item PoB does not (or only partly) calculate, as collectUnsupported reads them.
local function unsupportedItemLines(item)
	local out = {}
	for _, listName in ipairs(MOD_LINE_LISTS) do
		for _, modLine in ipairs(item[listName] or {}) do
			if modLineUnsupported(item, modLine) then
				out[#out + 1] = modLine.line
			end
		end
	end
	return setmetatable(out, { __jsontype = "array" })
end

-- The item a calc.itemPower candidate puts into the slot, in PoB item-text form.
local itemCandidate = {}

-- A whole item: PoB's item parser reads it, and the slot must take it (as setItem checks).
itemCandidate.item = function(candidate, slotName)
	if type(candidate.itemText) ~= "string" or candidate.itemText == "" then
		fail("invalid_params", "itemText is required")
	end
	local item = newItem(candidate.itemText)
	if not item.base then
		fail("invalid_params", "Path of Building could not read the item text")
	end
	if not build.itemsTab:IsItemValidForSlot(item, slotName) then
		fail("invalid_params", "Item does not fit this slot", slotName .. ": " .. tostring(item.baseName))
	end
	return { itemText = item:BuildRaw(), unsupportedLines = unsupportedItemLines(item) }
end

-- One mod line added after the explicit mods of the item the slot holds now. PoB's item parser
-- reads the new item; the line must come out as exactly one more explicit mod that PoB
-- calculates, otherwise the candidate fails (no delta for a line PoB ignores).
itemCandidate.mod = function(candidate, slotName)
	local line = candidate.modLine
	if type(line) ~= "string" or not line:match("%S") or line:find("[\r\n]") then
		fail("invalid_params", "modLine must be one non-blank line")
	end
	local slot = itemSlot(slotName)
	local held = slot.selItemId and slot.selItemId ~= 0 and build.itemsTab.items[slot.selItemId]
	if not held then
		fail("invalid_params", "The slot holds no item to add the mod line to", slotName)
	end
	local copy = newItem(held:BuildRaw())
	local before = #copy.explicitModLines
	table.insert(copy.explicitModLines, { line = line })
	local item = newItem(copy:BuildRaw())
	if not item.base then
		fail("calc_failed", "Path of Building could not read the item with the mod line", slotName)
	end
	local added = item.explicitModLines[before + 1]
	if #item.explicitModLines ~= before + 1 or not added then
		-- PoB drops an unreadable line on an item without parsed mods, or merges it with a
		-- neighbouring line: a line PoB's mod parser cannot read is one PoB does not calculate.
		local list, extra = modLib.parseMod((line:gsub("%b{}", "")))
		if not list or extra then
			fail("calc_failed", "Path of Building does not calculate this mod line", line)
		end
		fail("invalid_params", "Path of Building did not read the line as one mod line", line)
	end
	-- A line PoB does not calculate, or one whose variant tag does not apply to the item, would
	-- give a delta of zero; it fails instead.
	if not item:CheckModLineVariant(added) or modLineUnsupported(item, added) then
		fail("calc_failed", "Path of Building does not calculate this mod line", tostring(added.line))
	end
	return { itemText = item:BuildRaw(), unsupportedLines = setmetatable({}, { __jsontype = "array" }) }
end

-- Worker-internal (not part of the contract): the item text each calc.itemPower candidate puts into
-- the slot, or its failure. The supervisor calculates the items as evalBatch candidates (setItem).
-- An unknown slot fails the request; everything about one candidate fails only that candidate.
methods["item.candidates"] = function(params)
	if type(params.slot) ~= "string" or params.slot == "" then
		fail("invalid_params", "slot is required")
	end
	if type(params.candidates) ~= "table" or #params.candidates == 0 then
		fail("invalid_params", "candidates must be a non-empty list")
	end
	ensureFresh()
	ensureLoaded(params.handle, nil, nil)
	itemSlot(params.slot)
	local out = {}
	for i, candidate in ipairs(params.candidates) do
		local make = itemCandidate[candidate.kind]
		local ok, res = pcall(function()
			if not make then
				fail("invalid_params", "Unknown candidate kind", tostring(candidate.kind))
			end
			return make(candidate, params.slot)
		end)
		if ok then
			out[i] = { key = candidate.key, ok = true, itemText = res.itemText, unsupportedLines = res.unsupportedLines }
		else
			local err = asRpcError(res)
			out[i] = {
				key = candidate.key,
				ok = false,
				error = { kind = err.kind, detail = err.detail and (err.message .. ": " .. err.detail) or err.message },
			}
		end
	end
	return { results = setmetatable(out, { __jsontype = "array" }) }
end

methods["build.release"] = function(params)
	getState(params.handle)
	states[params.handle] = nil
	if current and current.handle == params.handle then
		current = nil
	end
	return setmetatable({}, { __jsontype = "object" })
end

methods["calc.stats"] = function(params)
	local profile = params.profile
	if type(profile) ~= "string" then
		fail("invalid_params", "profile is required")
	end
	local state = ensureLoaded(params.handle, profile, params.mainSkill, params.overrides)
	local warnings = buildWarnings()
	local stats = collectStats(warnings)
	local unsupported, sourced = collectUnsupported()
	local profileHash = init.profiles[profile].hash
	local pobVersion = tostring(launch.versionNumber)
	local mainSkill = currentMainSkill()
	local idParts = {
		pobVersion, dataReleaseId, init.dataHash, profile, profileHash, state.inputHash, mainSkill or "",
	}
	-- Only builds with overrides get an extra part, so ids of builds without them stay as they were.
	if overridesKey(params.overrides) ~= "" then
		idParts[#idParts + 1] = overridesKey(params.overrides)
	end
	local calcId = "calc-" .. sha2.sha256(table.concat(idParts, "\n")):sub(1, 40)
	return {
		calcId = calcId,
		pobVersion = pobVersion,
		dataReleaseId = dataReleaseId,
		calcProfile = profile,
		inputHash = state.inputHash,
		computedAt = utcNow(),
		mainSkill = mainSkill,
		overrides = overridesKey(params.overrides) ~= "" and setmetatable(params.overrides, { __jsontype = "object" }) or nil,
		stats = setmetatable(stats, { __jsontype = "object" }),
		warnings = setmetatable(warnings, { __jsontype = "array" }),
		unsupportedMods = setmetatable(unsupported, { __jsontype = "array" }),
		unsupportedModSources = setmetatable(sourced, { __jsontype = "array" }),
	}
end

-- Gate G2 for one state: it loads and calculates (as saved, no profile, since
-- parsing does not depend on enemy or buffs), PoB's notices and the lines PoB
-- does not calculate with their sources.
methods["calc.validate"] = function(params)
	ensureLoaded(params.handle, nil, nil, nil)
	local findings = {}
	for _, notice in ipairs(buildWarnings()) do
		if notice ~= "" then
			findings[#findings + 1] = { code = "pob_warning", message = notice }
		end
	end
	-- Fails with calc_failed when PoB produced no output for the state; the
	-- worker's own notices (e.g. values that are not finite) are not PoB's.
	local own = {}
	collectStats(own)
	for _, notice in ipairs(own) do
		findings[#findings + 1] = { code = "calc_notice", message = notice }
	end
	local _, sourced = collectUnsupported()
	return {
		ok = #findings == 0 and #sourced == 0,
		findings = setmetatable(findings, { __jsontype = "array" }),
		unsupportedMods = setmetatable(sourced, { __jsontype = "array" }),
	}
end

-- Worker-internal (not part of the contract): values tree-only candidates on the
-- build that is loaded already. Each candidate is applied to PoB's live passive
-- spec and its stats are read; before the next candidate the spec is put back
-- with PoB's own undo state (PassiveSpec:CreateUndoState / RestoreUndoState).
-- No XML is saved or loaded, which is what makes `calc.evalBatch` slow.
-- After the last candidate the spec is restored once more and all stats are
-- compared with the base before the first one. If they differ (`drifted`), the
-- numbers of this request must not be used: the worker reloads the build from
-- its stored XML and the supervisor calculates the candidates the slow way.
local TREE_OPS = { allocateNodes = true, deallocateNodes = true }

local function sameStats(a, b)
	for key, value in pairs(a) do
		if b[key] ~= value then
			return false
		end
	end
	for key in pairs(b) do
		if a[key] == nil then
			return false
		end
	end
	return true
end

-- The passive spec's state the way PoB saves it (PassiveSpec:Save): without free granted nodes,
-- with the weapon set of each node and the secondary ascendancy. PoB's own CreateUndoState keeps
-- granted nodes and reads the secondary ascendancy from another field, so a restore from it
-- does not return to the saved build.
local function snapshotSpec(spec)
	local hashList, weaponSets = {}, {}
	for nodeId, node in pairs(spec.allocNodes) do
		if not (node.isGrantedPassive and node.isFreeAllocate) then
			hashList[#hashList + 1] = nodeId
		end
		if spec.nodes[nodeId].allocMode and spec.nodes[nodeId].allocMode ~= 0 then
			weaponSets[nodeId] = spec.nodes[nodeId].allocMode
		end
	end
	local selections = {}
	for mastery, effect in pairs(spec.masterySelections) do
		selections[mastery] = effect
	end
	return {
		classId = spec.curClassId,
		ascendClassId = spec.curAscendClassId,
		secondaryAscendClassId = spec.curSecondaryAscendClassId,
		hashList = hashList,
		weaponSets = weaponSets,
		hashOverrides = copyTable(spec.hashOverrides, true),
		masteryEffects = selections,
		treeVersion = spec.treeVersion,
	}
end

local function sameSpec(a, b)
	if a.classId ~= b.classId or a.ascendClassId ~= b.ascendClassId or a.secondaryAscendClassId ~= b.secondaryAscendClassId then
		return false
	end
	local function sorted(list)
		local copy = {}
		for i, v in ipairs(list) do
			copy[i] = tostring(v)
		end
		table.sort(copy)
		return table.concat(copy, ",")
	end
	if sorted(a.hashList) ~= sorted(b.hashList) then
		return false
	end
	for id, set in pairs(a.weaponSets) do
		if b.weaponSets[id] ~= set then
			return false
		end
	end
	for id in pairs(b.weaponSets) do
		if a.weaponSets[id] == nil then
			return false
		end
	end
	for mastery, effect in pairs(a.masteryEffects) do
		if b.masteryEffects[mastery] ~= effect then
			return false
		end
	end
	for mastery in pairs(b.masteryEffects) do
		if a.masteryEffects[mastery] == nil then
			return false
		end
	end
	return true
end

local function restoreSpec(spec, state)
	-- PoB appends unknown (cluster subgraph) ids on every import and a failed allocation can leave
	-- the weapon set mode behind; neither may carry over from one candidate to the next.
	spec.allocMode = 0
	for i = #spec.allocSubgraphNodes, 1, -1 do
		spec.allocSubgraphNodes[i] = nil
	end
	spec:ImportFromNodeList(nil, state.classId, state.ascendClassId, state.secondaryAscendClassId, state.hashList, state.weaponSets, copyTable(state.hashOverrides, true), state.masteryEffects, state.treeVersion)
end

methods["calc.evalTree"] = function(params)
	local profile = params.profile
	if type(profile) ~= "string" then
		fail("invalid_params", "profile is required")
	end
	if type(params.candidates) ~= "table" or #params.candidates == 0 then
		fail("invalid_params", "candidates must be a non-empty list")
	end
	if type(params.metrics) ~= "table" then
		fail("invalid_params", "metrics is required")
	end
	for i, candidate in ipairs(params.candidates) do
		for _, op in ipairs(candidate.ops or {}) do
			if not TREE_OPS[op.op] then
				fail("invalid_params", "calc.evalTree only takes tree patches", "candidate " .. i .. ": " .. tostring(op.op))
			end
		end
	end
	-- CPU seconds of this worker per phase (os.clock): with the wall time the supervisor measures,
	-- the difference says whether a slow search is slow calculation or a starved worker.
	local timing = { loadMs = 0, patchMs = 0, calcMs = 0, restoreMs = 0, pathsAtOnce = 0 }
	local pathsBefore = pathsAllocatedAtOnce
	local function timed(field, fn, ...)
		local started = os.clock()
		local ok, first, second = pcall(fn, ...)
		timing[field] = timing[field] + (os.clock() - started) * 1000
		if not ok then
			error(first, 0)
		end
		return first, second
	end
	timed("loadMs", ensureLoaded, params.handle, profile, params.mainSkill, params.overrides)
	local loaded = current
	local baseStats = collectStats({})
	local snapshot = snapshotSpec(build.spec)
	local baseTree = allocatedPassives()
	local function recalc()
		build.buildFlag = true
		runCallback("OnFrame")
		local prompt = takePrompt()
		if prompt then
			fail("calc_failed", "Path of Building reported an error", prompt)
		end
	end
	-- Anything unexpected leaves PoB in an unknown state: the next request must reload.
	current = nil
	local results = {}
	local dirty = false
	local drifted = false
	for i, candidate in ipairs(params.candidates) do
		if dirty then
			-- A tree that does not return to the base makes every further number untrustworthy;
			-- the supervisor calculates the whole chunk the slow way.
			local back = pcall(timed, "restoreMs", function()
				restoreSpec(build.spec, snapshot)
				if not sameSpec(snapshot, snapshotSpec(build.spec)) then
					error("drift", 0)
				end
			end)
			if not back then
				drifted = true
				break
			end
			dirty = false
		end
		local result = { key = candidate.key }
		local ok, err = pcall(function()
			dirty = true
			local warnings = {}
			local intended = intendedPassives(baseTree, candidate.ops)
			for j, op in ipairs(candidate.ops) do
				local where = "op " .. j .. " (" .. tostring(op.op) .. ")"
				local applied, applyErr = pcall(timed, "patchMs", patchOps[op.op], op, warnings)
				if not applied then
					applyErr = asRpcError(applyErr)
					applyErr.detail = where .. (applyErr.detail and ": " .. applyErr.detail or "")
					error(applyErr, 0)
				end
			end
			checkTreeIntent(intended, warnings)
			if #warnings > 0 then
				-- Numbers of another state than the asked one are no answer (like confirm on the full path).
				fail("calc_failed", "Path of Building did not apply the patch as planned", table.concat(warnings, "; "))
			end
			timed("calcMs", recalc)
			local stats = collectStats({})
			local picked = {}
			for _, metric in ipairs(params.metrics) do
				picked[metric] = stats[metric]
			end
			result.ok = true
			result.stats = setmetatable(picked, { __jsontype = "object" })
		end)
		if not ok then
			err = asRpcError(err)
			result.ok = false
			result.error = { kind = err.kind, detail = err.detail or err.message }
		end
		results[i] = result
	end
	-- Back to the base, then prove it: same stats as before the first candidate.
	local restored = pcall(timed, "restoreMs", function()
		restoreSpec(build.spec, snapshot)
		recalc()
		if not sameStats(baseStats, collectStats({})) then
			error("drift", 0)
		end
	end)
	if restored and not drifted then
		-- Same numbers as the stored build, but PoB's object is not the one the stored XML
		-- produces (order of nodes when saved): patches and reachability reload it first.
		current = { handle = loaded.handle, profile = loaded.profile, mainSkill = loaded.mainSkill, overrides = loaded.overrides, restored = true }
	else
		drifted = true
		ensureLoaded(params.handle, profile, params.mainSkill, params.overrides)
	end
	timing.pathsAtOnce = pathsAllocatedAtOnce - pathsBefore
	return { results = setmetatable(results, { __jsontype = "array" }), drifted = drifted, timing = timing }
end

-- ---------------------------------------------------------------- loop

local function errorObject(kind, message, detail)
	return {
		code = CODES[kind] or -32000,
		message = message,
		data = { kind = kind, detail = detail },
	}
end

local function handleLine(line)
	local request, _, decodeErr = dkjson.decode(line)
	if type(request) ~= "table" then
		writeLine({ jsonrpc = "2.0", id = dkjson.null, error = {
			code = -32700, message = "Parse error", data = { kind = "invalid_params", detail = tostring(decodeErr) },
		} }, dkjson)
		return
	end
	local id = request.id
	if id == nil then
		id = dkjson.null
	end
	local method = methods[request.method]
	if not method then
		writeLine({ jsonrpc = "2.0", id = id, error = errorObject("unknown_method", "Method not supported by this worker", tostring(request.method)) }, dkjson)
		return
	end
	local params = type(request.params) == "table" and request.params or {}
	local ok, result = xpcall(function()
		return method(params)
	end, function(err)
		if getmetatable(err) == RpcError then
			return err
		end
		return { kind = "calc_failed", message = "Path of Building raised an error", detail = debug.traceback(tostring(err), 2) }
	end)
	if ok then
		writeLine({ jsonrpc = "2.0", id = id, result = result }, dkjson)
	else
		-- A failed load or calc can leave PoB's build object half-updated.
		current = nil
		writeLine({ jsonrpc = "2.0", id = id, error = errorObject(result.kind, result.message, result.detail) }, dkjson)
	end
end

while true do
	local line = io.read("*l")
	if line == nil then
		break
	end
	line = line:gsub("\r$", "")
	if line ~= "" then
		handleLine(line)
	end
end
