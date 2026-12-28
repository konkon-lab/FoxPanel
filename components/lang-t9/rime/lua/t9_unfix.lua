-- 九宫格拼音的按键处理，排在其余处理器之前。
-- 每个按键交给后面的处理器之前清除可选读法的属性：rime 沿用已有的候选时(退格撤销一次选词)过滤器不运行，
-- 属性不能保留前一段的读法；重新生成候选时由过滤器写入。
-- 读法已固定的音节(大写字母，后接分隔符 ')在输入串末尾时另处理两个键。
-- 退格：将该音节恢复为按下的键，不删除按键。
-- 分词键：不处理也不交出，输入和读法保持不变。输入已以分隔符结尾，后面的处理器收到第二个分隔符时会上屏首选。

local t9 = require("t9_table")

local ACCEPTED = 1   -- 该键已处理
local NOOP = 2       -- 交给后面的处理器

local function processor(key, env)
  if key:release() then
    return NOOP
  end
  local ctx = env.engine.context
  local input = ctx.input
  local name = key:repr()
  local head, fixed
  if ctx.caret_pos == #input then
    head, fixed = input:match("^(.-)(%u+)'$")
  end
  if fixed and name == "apostrophe" then
    return ACCEPTED
  end
  ctx:set_property(t9.PROPERTY, "")
  if fixed and name == "BackSpace" then
    ctx.input = head .. t9.keys(fixed)
    return ACCEPTED
  end
  return NOOP
end

return processor
