-- 九宫格拼音的过滤器。
-- 输入串：每个音节的按键替换为候选读音中对应的字母(mg gam → ni hao)。候选的注释是它的读音(方案里的 spelling_hints)，
-- 读音与输入串相同时没有注释；音节数与输入串不一致的候选保持不变。
-- 可选读法：第一个候选里第一个读法未固定的音节，其按键能拼出的全部音节，连同选用后的输入串写进会话属性 spellings，由输入法组件读取。
-- 读法已固定的音节在输入里是大写字母，后接分隔符 '。

local t9 = require("t9_table")

local PROPERTY = t9.PROPERTY

-- 候选的输入串分成音节：keys = 该音节的字母，at = 它在候选对应的输入里的位置(从 0 数)，gap = 它前面的分隔(自动加的空格不在输入里)。
-- 另返回最后一个音节之后的部分
local function parse(preedit)
  local runs, spaces, pos = {}, 0, 1
  while true do
    local first, last = preedit:find("%a+", pos)
    if not first then
      break
    end
    local gap = preedit:sub(pos, first - 1)
    spaces = spaces + select(2, gap:gsub(" ", ""))
    runs[#runs + 1] = { keys = preedit:sub(first, last), at = first - 1 - spaces, gap = gap }
    pos = last + 1
  end
  return runs, preedit:sub(pos)
end

-- 读法已固定的音节：字母均为大写
local function fixed(run)
  return run.keys == run.keys:upper()
end

-- 读音里的各音节；个数不是 count 时为 nil。词库里写作 lue、nue 的音节按 lve、nve 计，与音节表一致
local function syllables(spelling, count)
  local list = {}
  for s in spelling:gmatch("%a+") do
    list[#list + 1] = s:gsub("^([nl])ue$", "%1ve")
  end
  return #list == count and list or nil
end

-- 候选的读音。读音与候选的输入串相同时 rime 不写注释：各音节的读音即输入串里的字母
local function readings_of(comment, runs)
  if comment ~= "" then
    return syllables(comment, #runs)
  end
  local list = {}
  for i, run in ipairs(runs) do
    list[i] = run.keys:lower()
  end
  return list
end

-- 显示用的输入串和其中开头连续已固定部分的字数：各音节显示为读音里对应的字母，已固定的音节后面的分隔符显示为空格(在末尾时不显示)
local function shown(runs, tail, readings)
  local text, done, open = "", 0, false
  for i, run in ipairs(runs) do
    local before = runs[i - 1]
    local gap = (before and fixed(before) and run.gap == "'") and " " or run.gap
    local s = readings[i]
    text = text .. gap .. (#s >= #run.keys and s:sub(1, #run.keys) or run.keys:lower())
    -- nv、lv 显示为 nü、lü
    text = text:gsub("([nl])v", "%1ü")
    open = open or not fixed(run)
    if not open then
      done = utf8.len(text)
    end
  end
  local last = runs[#runs]
  if not (last and fixed(last) and tail == "'") then
    text = text .. tail
  end
  return text, done
end

-- 属性的内容：第一行是「输入\t显示的输入串里已固定部分的字数」，其后每行一个可选读法「读法\t选用后的输入」，
-- 输入串正在使用的读法前加 *、排在最前。start = 候选对应的输入在整个输入里的位置
local function published(input, start, runs, readings, done)
  local lines = { input .. "\t" .. done }
  for i, run in ipairs(runs) do
    if not fixed(run) then
      local at = start + run.at
      local head, rest = input:sub(1, at), input:sub(at + #run.keys + 1)
      if rest:sub(1, 1) == "'" then
        rest = rest:sub(2)
      end
      local current = readings and readings[i]
      local options = {}
      for _, s in ipairs(t9.readings[run.keys] or {}) do
        local line = s .. "\t" .. head .. s:upper() .. "'" .. rest
        if s == current then
          table.insert(options, 1, "*" .. line)
        else
          options[#options + 1] = line
        end
      end
      for _, line in ipairs(options) do
        lines[#lines + 1] = line
      end
      break
    end
  end
  return table.concat(lines, "\n")
end

local function filter(input, env)
  local ctx = env.engine.context
  local first = true
  for cand in input:iter() do
    local genuine = cand:get_genuine()
    local runs, tail = parse(genuine.preedit)
    local readings = readings_of(genuine.comment, runs)
    local text, done = genuine.preedit, 0
    if readings then
      text, done = shown(runs, tail, readings)
    end
    if first then
      first = false
      ctx:set_property(PROPERTY, published(ctx.input, cand.start, runs, readings, done))
    end
    genuine.preedit = text
    yield(cand)
  end
  if first then
    ctx:set_property(PROPERTY, "")
  end
end

return filter
