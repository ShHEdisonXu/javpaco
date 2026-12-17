#!/usr/bin/env node
'use strict'
/* =============================================================================
 * guard.js —— 零依赖静态守卫（P0 止血，不引入 eslint）
 *
 * 为什么不用 eslint：本仓库 17k 行单文件 + 29k 行 HTML，跑一遍标准规则集会刷出
 * 上千条存量告警，噪音淹没信号，最后一定会被 --quiet 掉。这里只保留**历史上真的
 * 出过事故**的 7 类检查，全部零误报，红了就是真的有问题。
 *
 * 每条检查都对应一次真实事故（见 javpaco-nas-deploy / javpaco-github-release 的踩坑记录）：
 *   ① 语法        —— 改完就是 SyntaxError，容器起不来
 *   ② 顶层重名    —— 后定义的静默覆盖前面的，功能悄悄失效
 *   ③ 运行时编译  —— new Function / eval 让语法错误推迟到点击那一刻
 *   ④ HTML 属性   —— onclick="a("b")" 被提前截断 → Unexpected end of input
 *   ⑤ Dockerfile  —— COPY 的源不存在，构建直接失败（sample-cache 那次的教训）
 *   ⑥ 镜像完整性  —— server.js 会读的根文件没被 COPY，容器里静默缺失（本地跑得好好的）
 *   ⑦ 合规        —— sample-cache 重回镜像（第三方影片封面/元数据，AUP + DMCA）
 *
 * 用法：node scripts/guard.js        全部检查，有问题退出码 1
 *      node scripts/guard.js --warn 只告警不失败
 * ========================================================================== */
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const ROOT = path.join(__dirname, '..')
const WARN_ONLY = process.argv.includes('--warn')

const problems = []
const notes = []
const fail = (check, file, msg) => problems.push({ check, file, msg })

/* ---------------- ① 语法 ---------------- */
function collectJs (dir, out = [], depth = 0) {
  if (depth > 3) return out
  let ents = []
  try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch (_) { return out }
  for (const e of ents) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === 'runtime') continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) collectJs(p, out, depth + 1)
    else if (e.name.endsWith('.js')) out.push(p)
  }
  return out
}

const jsFiles = collectJs(ROOT)
for (const f of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' })
  } catch (e) {
    const msg = String(e.stderr || e.message).split('\n').filter(Boolean).slice(0, 2).join(' ')
    fail('① 语法', path.relative(ROOT, f), msg)
  }
}
notes.push(`① 语法：检查 ${jsFiles.length} 个 .js 文件`)

/* ---------------- ②③ 逐文件文本检查 ---------------- */
const SERVER = path.join(ROOT, 'server.js')

function topLevelFunctions (src) {
  const re = /^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/gm
  const seen = new Map()
  let m
  while ((m = re.exec(src))) {
    const name = m[1]
    const line = src.slice(0, m.index).split('\n').length
    if (seen.has(name)) {
      fail('② 顶层重名', 'server.js', `function ${name} 重复定义，首次在第 ${seen.get(name)} 行，再次第 ${line} 行`)
    } else seen.set(name, line)
  }
  return seen.size
}

function runtimeCompile (src, file) {
  /* 去掉块注释与整行注释后再找 —— 否则注释里出现的 eval 字样会误报。
   * 只处理块注释和行首双斜杠，不碰行尾双斜杠（server.js 里到处是 https 协议头，按行尾切会把代码切没）。 */
  const code = []
  let inBlock = false
  for (const ln of src.split('\n')) {
    const t = ln.trim()
    if (inBlock) { if (t.includes('*/')) inBlock = false; continue }
    if (t.startsWith('/*')) { if (!t.includes('*/')) inBlock = true; continue }
    if (t.startsWith('//') || t.startsWith('*')) continue
    code.push(ln)
  }
  const clean = code.join('\n')
  const patterns = [
    [/\bnew\s+Function\s*\(/g, 'new Function('],
    [/(?<![\w$.])eval\s*\(/g, 'eval(']
  ]
  for (const [re, label] of patterns) {
    const n = (clean.match(re) || []).length
    if (n) fail('③ 运行时编译', file, `${label} 出现 ${n} 次（语法错误会推迟到点击时才爆）`)
  }
}

if (fs.existsSync(SERVER)) {
  const src = fs.readFileSync(SERVER, 'utf8')
  const n = topLevelFunctions(src)
  runtimeCompile(src, 'server.js')
  notes.push(`② 顶层函数：${n} 个，无重名`)
}

/* ---------------- ④ HTML 属性未闭合 ---------------- */
const HTML = path.join(ROOT, 'index.html')
if (fs.existsSync(HTML)) {
  const lines = fs.readFileSync(HTML, 'utf8').split('\n')
  let n = 0
  lines.forEach((ln, i) => {
    /* 属性值以 " 开头但到行尾都没有闭合 —— 典型是内层引号没转义被截断 */
    if (/\son[a-z]+\s*=\s*"[^"]*$/.test(ln)) {
      n++
      fail('④ HTML 属性', `index.html:${i + 1}`, '内联事件属性值到行尾未闭合（引号被截断）')
    }
  })
  if (!n) notes.push('④ 内联事件属性：全部闭合')
}

/* ---------------- ⑤ Dockerfile COPY 源存在性 ---------------- */
const DOCKERFILE = path.join(ROOT, 'Dockerfile')
let dockerSrc = ''
let copiedNames = new Set()          // Dockerfile 带进镜像的文件/目录名（供 ⑥ 用）
if (fs.existsSync(DOCKERFILE)) {
  dockerSrc = fs.readFileSync(DOCKERFILE, 'utf8')
  const lines = dockerSrc.split('\n')
  let checked = 0
  for (const raw of lines) {
    const ln = raw.trim()
    if (!/^COPY\s/i.test(ln)) continue
    /* 去掉 --from/--chown 之类的 flag，取源与目标 */
    const parts = ln.replace(/^COPY\s+/i, '').split(/\s+/).filter(p => !p.startsWith('--'))
    if (parts.length < 2) continue
    const sources = parts.slice(0, -1)
    for (const s of sources) {
      if (/[*?\[]/.test(s)) continue                    // 通配符不静态判断
      if (/^https?:/i.test(s)) continue
      copiedNames.add(path.basename(s.replace(/\/+$/, '')))
      const p = path.join(ROOT, s)
      checked++
      if (!fs.existsSync(p)) {
        fail('⑤ Dockerfile', 'Dockerfile', `COPY 源不存在：${s}（构建会直接失败）`)
      }
    }
  }
  notes.push(`⑤ Dockerfile：校验 ${checked} 个 COPY 源`)
}

/* ---------------- ⑥ 镜像完整性：server.js 读的根文件必须进镜像 ----------------
 * 这一类事故最阴：本地跑（目录里什么都有）一切正常，容器里少个 json 就静默降级
 * 或直接 500，而报错信息完全不提「你没 COPY 这个文件」。 */
if (dockerSrc && fs.existsSync(SERVER)) {
  /* runtime 生成的 / 可选的，不该要求 COPY */
  const RUNTIME_OK = new Set([
    'server-config.json', 'userdata.json', 'watch.json', 'media-path.txt',
    'autoscan-state.json', 'roster-sync-state.json', 'deadlink.json',
    'cache', 'actresses', 'actresses.json', 'sample-cache',
    /* mdcx-data：MDCX 离线番号库（c_number.json + mapping_*.xml + zhcdict.json），
     * 2026-12-16 融合。属第三方资源，不进仓库也不进镜像（同 sample-cache 的合规考量），
     * 由部署方按需注入到 /app/mdcx-data；server.js 的 mdcxTitleMap/mdcxNameMaps
     * 对缺文件全程 try/catch 兜底，缺失只少了「在线刮削被拦时补标题/译名」的兜底，不影响主流程。 */
    'mdcx-data'
  ])
  const src = fs.readFileSync(SERVER, 'utf8')
  const refs = new Set()
  const re = /path\.join\(\s*UI_ROOT\s*,\s*'([^']+)'/g
  let m
  while ((m = re.exec(src))) refs.add(m[1].split('/')[0])
  let n = 0
  let bad = 0
  for (const name of refs) {
    if (RUNTIME_OK.has(name)) continue
    n++
    if (!copiedNames.has(name)) {
      bad++
      fail('⑥ 镜像完整性', 'Dockerfile', `server.js 会读 ${name}，但镜像里没有（加上 COPY，或确认它确实是运行时生成）`)
    }
  }
  if (!bad) notes.push(`⑥ 镜像完整性：server.js 依赖的 ${n} 个根文件均在 COPY 清单里`)
}

/* ---------------- ⑦ 合规：sample-cache 不许回到镜像 ---------------- */
if (dockerSrc && /^COPY\s+.*\bsample-cache\b/im.test(dockerSrc)) {
  fail('⑦ 合规', 'Dockerfile', 'sample-cache 是第三方影片封面/元数据，不得随镜像分发（见 .gitignore 顶部说明）')
} else if (dockerSrc) {
  notes.push('⑦ 合规：sample-cache 未进镜像')
}

/* ---------------- 汇总 ---------------- */
const byCheck = problems.reduce((acc, p) => {
  (acc[p.check] = acc[p.check] || []).push(p)
  return acc
}, {})

for (const n of notes) console.log('  ' + n)

if (!problems.length) {
  console.log('\n✓ guard 全部通过（7 类检查，0 问题）')
  process.exit(0)
}

console.log('')
for (const [check, list] of Object.entries(byCheck)) {
  console.log(`${check}：${list.length} 处`)
  for (const p of list.slice(0, 20)) console.log(`  ✗ ${p.file}  ${p.msg}`)
  if (list.length > 20) console.log(`  … 另有 ${list.length - 20} 处`)
}
console.log(`\n共 ${problems.length} 处问题${WARN_ONLY ? '（--warn 模式，退出码 0）' : ''}`)
process.exit(WARN_ONLY ? 0 : 1)
