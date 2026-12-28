-- 九宫格拼音的退格：输入串末尾是读法已固定的音节(大写字母，后接分隔符)时，退格将其恢复为按下的键，不删除按键。
-- 其余情况交给后面的处理器。

local t9 = require("t9_table")

local ACCEPTED = 1   -- 该键已处理
local NOOP = 2       -- 交给后面的处理器

local function processor(key, env)
  if key:release() or key:repr() ~= "BackSpace" then
    return NOOP
  end
  local ctx = env.engine.context
  local input = ctx.input
  if ctx.caret_pos ~= #input then
    return NOOP
  end
  local head, fixed = input:match("^(.-)(%u+)'?$")
  if not fixed then
    return NOOP
  end
  ctx.input = head .. t9.keys(fixed)
  return ACCEPTED
end

return processor
