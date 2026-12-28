-- 九宫格拼音的键位和音节表：字母所在的键、各键位串能拼出的音节，和写可选读法的会话属性的名字。过滤器(t9_pinyin.lua)和按键处理(t9_unfix.lua)共用。

local M = {}

-- 会话属性的名字：过滤器把可选读法写在其中，由输入法组件读取
M.PROPERTY = "spellings"

-- 键 → 该键上的字母；键以本组的第一个字母表示，与方案 speller/algebra 的 xlit 一致
local GROUPS = { a = "abc", d = "def", g = "ghi", j = "jkl", m = "mno", p = "pqrs", t = "tuv", w = "wxyz" }

local key_of = {}
for key, letters in pairs(GROUPS) do
  for letter in letters:gmatch(".") do
    key_of[letter] = key
  end
end

-- 一串字母(不分大小写)各自所在的键
function M.keys(letters)
  return (letters:lower():gsub("%a", key_of))
end

-- 词库(四叶草拼音)里的全部音节，ü 写作 v
local SYLLABLES = [[
a ai an ang ao
ba bai ban bang bao bei ben beng bi bian biao bie bin bing bo bu
ca cai can cang cao ce cei cen ceng cha chai chan chang chao che chen cheng chi chong chou chu chua chuai chuan chuang chui chun chuo
ci cong cou cu cuan cui cun cuo
da dai dan dang dao de dei den deng di dia dian diao die din ding diu dong dou du duan dui dun duo
e ei en eng er
fa fan fang fei fen feng fiao fo fou fu
ga gai gan gang gao ge gei gen geng gong gou gu gua guai guan guang gui gun guo
ha hai han hang hao he hei hen heng hm hng hong hou hu hua huai huan huang hui hun huo
ji jia jian jiang jiao jie jin jing jiong jiu ju juan jue jun
ka kai kan kang kao ke kei ken keng kong kou ku kua kuai kuan kuang kui kun kuo
la lai lan lang lao le lei len leng li lia lian liang liao lie lin ling liu lo long lou lu luan lun luo lv lve
ma mai man mang mao me mei men meng mi mian miao mie min ming miu mo mou mu
na nai nan nang nao ne nei nen neng ni nia nian niang niao nie nin ning niu nong nou nu nuan nun nuo nv nve
o ou
pa pai pan pang pao pei pen peng pi pian piao pie pin ping po pou pu
qi qia qian qiang qiao qie qin qing qiong qiu qu quan que qun
ran rang rao re ren reng ri rong rou ru rua ruan rui run ruo
sa sai san sang sao se sen seng sha shai shan shang shao she shei shen sheng shi shou shu shua shuai shuan shuang shui shun shuo
si song sou su suan sui sun suo
ta tai tan tang tao te tei teng ti tian tiao tie ting tong tou tu tuan tui tun tuo
wa wai wan wang wei wen weng wo wong wu
xi xia xian xiang xiao xie xin xing xiong xiu xu xuan xue xun
ya yan yang yao ye yi yin ying yo yong you yu yuan yue yun
za zai zan zang zao ze zei zen zeng zha zhai zhan zhang zhao zhe zhei zhen zheng zhi zhong zhou zhu zhua zhuai zhuan zhuang zhui zhun zhuo
zi zong zou zu zuan zui zun zuo
]]

-- 键位串 → 恰好由这些键拼出的音节，按字母顺序
M.readings = {}
for syllable in SYLLABLES:gmatch("%S+") do
  local keys = M.keys(syllable)
  local list = M.readings[keys] or {}
  list[#list + 1] = syllable
  M.readings[keys] = list
end

return M
