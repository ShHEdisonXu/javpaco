'use strict'
/* =============================================================================
 * 启动参数单测（P0-2 回归）：命令行传进来的媒体目录，不能被 recomputeMediaRoot()
 * 在没有配置库时打回 '/'(Unix) / C:\(Win)。
 *
 * 用真实子进程起 server.js，而不是把函数抠出来模拟 —— 这个 bug 恰恰出在
 * 「resolveMediaRoot() 取到了 argv[2]，随后启动期的 recomputeMediaRoot() 又把它覆盖」
 * 这个跨函数时序上，单测函数体是测不出来的。
 * ========================================================================== */
const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { spawn } = require('node:child_process')

const ROOT = path.join(__dirname, '..')
const SERVER = path.join(ROOT, 'server.js')

const sleep = ms => new Promise(r => setTimeout(r, ms))

async function waitJson (url, timeoutMs = 20000) {
  const until = Date.now() + timeoutMs
  let last = ''
  while (Date.now() < until) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(1500) })
      if (r.ok) return await r.json()
      last = 'HTTP ' + r.status
    } catch (e) { last = e.message }
    await sleep(200)
  }
  throw new Error('服务未就绪：' + last)
}

test('原生模式：命令行媒体目录写入 argv[2] 后不会被打回根目录', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-startup-'))
  const media = path.join(tmp, 'media')
  fs.mkdirSync(media)
  fs.writeFileSync(path.join(media, 'SAMPLE-001.mp4'), 'test fixture')
  const port = 20000 + Math.floor(Math.random() * 20000)

  const child = spawn(process.execPath, [SERVER, media, String(port)], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      JP_MAC: '1', JP_CACHE: path.join(tmp, 'cache'), PORT: String(port)
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let log = ''
  child.stdout.on('data', d => { log += String(d) })
  child.stderr.on('data', d => { log += String(d) })

  t.after(() => {
    try { child.kill('SIGTERM') } catch (_) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (_) {}
  })

  const j = await waitJson(`http://127.0.0.1:${port}/api/library`)
  assert.equal(j.native, true, '应当以原生模式启动，日志：' + log)
  assert.equal(j.root, path.resolve(media), '媒体根应等于 argv[2]，实际：' + j.root + '；日志：' + log)
})
