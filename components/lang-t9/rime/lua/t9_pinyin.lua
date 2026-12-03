-- 九宫格拼音的输入串：每个音节按下的键换成候选读音里对应的那几个字母(mg gam → ni hao)。
-- 候选的注释是它的读音(方案里的 spelling_hints)；没有读音、音节数和输入串对不上的候选不动。

-- keys = 输入串(按音节分开的键)，spelling = 读音(音节之间有空格)；返回显示用的输入串
local function shown(keys, spelling)
  local syllables = {}
  for s in spelling:gmatch("%a+") do
    syllables[#syllables + 1] = s
  end
  local n = 0
  local text = keys:gsub("%a+", function(run)
    n = n + 1
    local s = syllables[n]
    return s and #s >= #run and s:sub(1, #run) or run
  end)
  if n ~= #syllables then
    return keys
  end
  -- nv、lv 显示成 nü、lü
  return (text:gsub("([nl])v", "%1ü"))
end

local function filter(input)
  for cand in input:iter() do
    local genuine = cand:get_genuine()
    if genuine.comment ~= "" then
      genuine.preedit = shown(genuine.preedit, genuine.comment)
    end
    yield(cand)
  end
end

return filter
