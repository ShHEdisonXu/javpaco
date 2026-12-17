'use strict'
/* =============================================================================
 * mdcng.js 纯函数单测（P0 止血第一批）
 *
 * 定位：**characterization test（行为固化）**。这些断言记录的是"当前行为"，
 * 不是"理想行为"。目的是让任何重构/迁移立刻暴露差异。
 * 如果某条断言确实需要改，请在同一个提交里改测试并写明原因，不要默默改断言。
 *
 * 为什么从 mdcng.js 开始：它是全项目唯一「依赖注入 + 无全局状态 + 有 module.exports」
 * 的模块，零改造即可测。测试跑不起来的功能，等于没有。
 *
 * 已知缺陷（刻意固化，不是遗漏）：
 *   splitNumber('123456') → serial_name='1', serial_number='23456'
 *   纯数字串会被非贪婪前缀切错。当前靠上层 never 传纯数字番号来规避，
 *   修它需要先确认 mdc-ng 的语义，因此这里只锁行为、不改逻辑。
 * ========================================================================== */
const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')

const MOD = path.join(__dirname, '..', 'mdcng.js')
const M = require(MOD)

/* listRules 会打一行站点适配日志，测试里没必要污染输出 */
function quiet (fn) {
  const orig = console.log
  console.log = () => {}
  try { return fn() } finally { console.log = orig }
}

describe('splitNumber：番号拆分', () => {
  test('常规横杠番号', () => {
    assert.deepEqual(M.splitNumber('SSIS-001'), {
      raw: 'SSIS-001', serial_name: 'SSIS', serial_number: '001', serial_number_trim_0: '1'
    })
  })

  test('无横杠番号等价（ssis001 / SSIS001 / SSIS_001 都归一到同一组）', () => {
    const want = { serial_name: 'SSIS', serial_number: '001', serial_number_trim_0: '1' }
    for (const c of ['ssis001', 'SSIS001', 'SSIS_001']) {
      const got = M.splitNumber(c)
      assert.equal(got.serial_name, want.serial_name, c)
      assert.equal(got.serial_number, want.serial_number, c)
      assert.equal(got.serial_number_trim_0, want.serial_number_trim_0, c)
    }
  })

  test('FC2-PPV 前缀保留在 serial_name 里', () => {
    const got = M.splitNumber('FC2-PPV-123456')
    assert.equal(got.serial_name, 'FC2-PPV')
    assert.equal(got.serial_number, '123456')
  })

  test('FC2 短写不自动补 PPV', () => {
    assert.equal(M.splitNumber('FC2-123456').serial_name, 'FC2')
  })

  test('trim_0 去掉前导零，全零时保留原值', () => {
    assert.equal(M.splitNumber('SSIS-001').serial_number_trim_0, '1')
    assert.equal(M.splitNumber('SSIS-000').serial_number_trim_0, '000')
  })

  test('特殊厂牌 STARS 正常拆分', () => {
    const got = M.splitNumber('STARS-123')
    assert.equal(got.serial_name, 'STARS')
    assert.equal(got.serial_number, '123')
  })

  test('空串不抛错，全部字段为空', () => {
    assert.deepEqual(M.splitNumber(''), {
      raw: '', serial_name: '', serial_number: '', serial_number_trim_0: ''
    })
  })

  test('【已知缺陷】纯数字串会被切成 name=1 / number=23456', () => {
    const got = M.splitNumber('123456')
    assert.equal(got.serial_name, '1')
    assert.equal(got.serial_number, '23456')
  })
})

describe('fmtNumber：搜索用番号规范化', () => {
  test('默认补横杠', () => {
    assert.equal(M.fmtNumber('SSIS001', {}), 'SSIS-001')
  })

  test('with_dash:false 去掉横杠', () => {
    assert.equal(M.fmtNumber('SSIS-001', { with_dash: false }), 'SSIS001')
  })

  test('case 规范化', () => {
    assert.equal(M.fmtNumber('SSIS-001', { case: 'lower' }), 'ssis-001')
    assert.equal(M.fmtNumber('ssis-001', { case: 'upper' }), 'SSIS-001')
    assert.equal(M.fmtNumber('ssis-001', { uppercase: true }), 'SSIS-001')
  })

  test('only_number 只留数字段', () => {
    assert.equal(M.fmtNumber('SSIS-001', { only_number: true }), '001')
  })

  test('fc2_with_ppv 给 FC2 补 PPV', () => {
    assert.equal(M.fmtNumber('FC2-123456', { fc2_with_ppv: true }), 'FC2-PPV-123456')
  })

  test('空 fmt 不抛错', () => {
    assert.equal(M.fmtNumber('SSIS-001'), 'SSIS-001')
  })
})

describe('baseContext：模板变量上下文', () => {
  test('dmm_cid = 厂牌小写 + 五位补零', () => {
    const ctx = M.baseContext(null, 'SSIS-001')
    assert.equal(ctx.dmm_cid, 'ssis00001')
    assert.equal(ctx.number_00, 'SSIS-00001')
    assert.equal(ctx.number, 'SSIS-001')
    assert.equal(ctx.base_url, '')
  })

  test('三位数补到五位（STARS-123 → stars00123）', () => {
    const ctx = M.baseContext({ base_url: 'https://x.test' }, 'STARS-123')
    assert.equal(ctx.dmm_cid, 'stars00123')
    assert.equal(ctx.base_url, 'https://x.test')
  })

  test('厂牌里的非字母数字不进入 cid', () => {
    assert.ok(!/[-_\s]/.test(M.baseContext(null, 'FC2-PPV-123456').dmm_cid))
  })
})

describe('strfmt：模板替换', () => {
  test('已知变量替换', () => {
    assert.equal(M.strfmt('/s?kw={number}', { number: 'SSIS-001' }), '/s?kw=SSIS-001')
  })

  test('未定义变量原样保留（不替换成 undefined）', () => {
    assert.equal(M.strfmt('{a}-{b}', { a: '1' }), '1-{b}')
  })

  test('null/undefined 模板返回空串', () => {
    assert.equal(M.strfmt(null, {}), '')
    assert.equal(M.strfmt(undefined, {}), '')
  })

  test('同一变量多次出现全部替换', () => {
    assert.equal(M.strfmt('{n}/{n}', { n: 'X' }), 'X/X')
  })
})

describe('applyProcesses：字段后处理', () => {
  test('string replace 支持多个 from', () => {
    assert.deepEqual(
      M.applyProcesses(['ABC-DEF'], [{ type: 'string', replace: { from: ['-', '_'], to: '' } }]),
      ['ABCDEF']
    )
  })

  test('string case 大小写', () => {
    assert.deepEqual(M.applyProcesses(['abc'], [{ type: 'string', case: 'upper' }]), ['ABC'])
    assert.deepEqual(M.applyProcesses(['ABC'], [{ type: 'string', case: 'lower' }]), ['abc'])
  })

  test('regex extract 取分组', () => {
    assert.deepEqual(
      M.applyProcesses(['时长 120 分'], [{ type: 'regex', extract: { pattern: '(\\d+)', group: 1 } }]),
      ['120']
    )
  })

  test('regex replace 全局替换', () => {
    assert.deepEqual(
      M.applyProcesses(['a1b2'], [{ type: 'regex', replace: { pattern: '\\d', to: '#' } }]),
      ['a#b#']
    )
  })

  test('number divide 保留两位', () => {
    assert.deepEqual(M.applyProcesses(['1200'], [{ type: 'number', divide: 60 }]), ['20'])
  })

  test('duration_to_minutes 时+分', () => {
    assert.deepEqual(M.applyProcesses(['2 時間 30 分'], [{ type: 'duration_to_minutes' }]), ['150'])
  })

  test('duration_to_minutes 秒 ≥30 进一位', () => {
    assert.deepEqual(M.applyProcesses(['45分40秒'], [{ type: 'duration_to_minutes' }]), ['46'])
  })

  test('坏正则不抛错，视为无变化', () => {
    assert.doesNotThrow(() => M.applyProcesses(['x'], [{ type: 'regex', replace: { pattern: '([', to: '' } }]))
  })

  test('processes 为空时原样返回（不做空值过滤）', () => {
    assert.deepEqual(M.applyProcesses(['', '  ', 'x'], []), ['', '  ', 'x'])
  })

  test('未知 process 类型被忽略', () => {
    assert.deepEqual(M.applyProcesses(['x'], [{ type: '__nope__' }]), ['x'])
  })
})

describe('parseDateFmt：日期格式化', () => {
  test('标准 %Y-%m-%d', () => {
    assert.equal(M.parseDateFmt('2024-03-05', '%Y-%m-%d'), '2024-03-05')
  })

  test('斜杠分隔 + 一位月日补零', () => {
    assert.equal(M.parseDateFmt('2024/3/5', '%Y/%m/%d'), '2024-03-05')
  })

  test('中文分隔兜底', () => {
    assert.equal(M.parseDateFmt('2024年3月5日', '%Y年%m月%d日'), '2024-03-05')
  })

  test('完全解析不出时退回通用正则', () => {
    assert.equal(M.parseDateFmt('发行 2024-03-05 上市', '%Y-%m-%d'), '2024-03-05')
  })

  test('没有年份返回空串', () => {
    assert.equal(M.parseDateFmt('无日期', '%Y-%m-%d'), '')
  })

  test('空输入返回空串', () => {
    assert.equal(M.parseDateFmt('', '%Y-%m-%d'), '')
  })
})

describe('evalXPath / evalAny：XPath 求值', () => {
  const HTML = '<div class="a b"><h5>SSIS-001 标题</h5><a href="/v/1">链接</a><span>  </span></div>'
  const doc = M.parseHtml(HTML, 'https://t.test/')

  test('按标签名求值能选中（jsdom nodeName 大写那个坑）', () => {
    assert.deepEqual(M.evalXPath(doc, '//h5/text()'), ['SSIS-001 标题'])
    assert.deepEqual(M.evalXPath(doc, '//a/text()'), ['链接'])
  })

  test('class 包含匹配', () => {
    assert.deepEqual(M.evalXPath(doc, "//div[contains(@class,'a')]/h5/text()"), ['SSIS-001 标题'])
  })

  test('属性节点取 value', () => {
    assert.deepEqual(M.evalXPath(doc, '//a/@href'), ['/v/1'])
  })

  test('空白文本被丢弃', () => {
    assert.deepEqual(M.evalXPath(doc, '//span/text()'), [])
  })

  test('evalAny 取第一条有结果的表达式', () => {
    assert.deepEqual(M.evalAny(doc, ['//nope/text()', '//h5/text()'], {}), ['SSIS-001 标题'])
  })

  test('空表达式与非法表达式都返回空数组，不抛错', () => {
    assert.deepEqual(M.evalXPath(doc, ''), [])
    assert.deepEqual(M.evalXPath(doc, '//[['), [])
    assert.deepEqual(M.evalAny(doc, null, {}), [])
  })

  test('parseHtml 拿到坏 HTML 不抛错', () => {
    assert.doesNotThrow(() => M.parseHtml('<<<>>>', 'https://t.test/'))
  })
})

describe('规则注册表：资产体检', () => {
  /* 断言改为「规则目录里有多少 yaml，就得加载出多少条」，不再写死常数。
   * 原写死 13，2026-12 陆续补规则到 22 条后每次都会误报；改动态后仍能在
   * 某条 yaml 解析失败/缺 name（加载数 < 文件数）时抓住真问题。 */
  test('mdc-ng 规则全部可加载', () => {
    const rules = quiet(() => M.listRules())
    const ruleDir = path.join(__dirname, '..', 'rules', 'mdc-ng')
    const yamlCount = fs.readdirSync(ruleDir).filter(f => /\.ya?ml$/i.test(f)).length
    assert.equal(Object.keys(rules).length, yamlCount, '有规则 yaml 解析失败或缺 name')
    for (const [name, r] of Object.entries(rules)) {
      assert.equal(r.name, name, '键名应与 name 一致：' + name)
      assert.ok(r.base_url, name + ' 缺 base_url')
      assert.ok(Array.isArray((r.detail || {}).rules), name + ' 缺 detail.rules')
    }
  })

  test('provider id 能经别名找到规则（airav_io → Ariav_io）', () => {
    const r = quiet(() => M.ruleFor('airav_io'))
    assert.equal(r && r.name, 'Ariav_io')
  })

  test('大小写/下划线不敏感（miss_av → MissAV）', () => {
    const r = quiet(() => M.ruleFor('miss_av'))
    assert.equal(r && r.name, 'MissAV')
  })

  test('不存在的源返回 null，不抛错', () => {
    assert.equal(quiet(() => M.ruleFor('__nope__')), null)
  })
})

describe('scrape：主入口的失败路径（不发网络请求）', () => {
  test('没有规则时返回 ok:false 并给原因', async () => {
    const r = await M.scrape('__nope__', 'SSIS-001', async () => '')
    assert.equal(r.ok, false)
    assert.match(r.reason, /没有该数据源的 mdc-ng 规则/)
    assert.deepEqual(r.fields, {})
  })

  test('规则默认关闭时明确说明（enabled:false）', async () => {
    const rules = quiet(() => M.listRules())
    const off = Object.values(rules).find(r => r.enabled === false)
    if (!off) return            // 当前没有默认关闭的规则，跳过
    const r = await M.scrape(off.name, 'SSIS-001', async () => '')
    assert.equal(r.ok, false)
    assert.match(r.reason, /enabled: false/)
  })
})
