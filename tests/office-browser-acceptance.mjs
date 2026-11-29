// Run with the disposable office-fresh workdir as the first argument. The local
// application must be configured for that same stack with its publishable key.
// VW_PLAYWRIGHT_MODULE and VW_CHROME_PATH may point to existing installations.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { createClient } from '@supabase/supabase-js'

const app = new URL(process.env.VW_APP_URL ?? 'http://127.0.0.1:54601')
assert.equal(app.hostname, '127.0.0.1')
const workdir = process.argv[2]
assert.match(workdir ?? '', /^\/tmp\/virtual-workspace-local-test\/office-fresh\.[a-zA-Z0-9]+$/)
const api = 'http://127.0.0.1:54421'
const stack = 'supabase_db_vw-office-fresh'
const cli = process.env.VW_SUPABASE_CLI ?? './node_modules/.bin/supabase'
let key
try {
  const status = JSON.parse(execFileSync(cli, ['--workdir', workdir, 'status', '-o', 'json'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  }))
  assert.equal(status.API_URL, api)
  key = status.PUBLISHABLE_KEY || status.ANON_KEY
  assert.equal(typeof key, 'string')
} catch {
  throw new Error('Cannot verify the fresh local Supabase gateway')
}

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.VW_PLAYWRIGHT_MODULE ?? 'playwright-core')
const browser = await chromium.launch({ executablePath: process.env.VW_CHROME_PATH })
const alpha = randomUUID()
const beta = randomUUID()
const emails = []
const clients = []
const contexts = []
const map = page => page.locator('.office-map')
const badge = page => page.locator('.office-status-connected')
const avatar = (page, user) => page.locator('.office-avatar').filter({ hasText: user.name })
const position = element => element.evaluate(node => ({
  x: node.style.left,
  y: node.style.top,
  moving: node.classList.contains('office-avatar-moving'),
}))
const live = page => badge(page).waitFor({ timeout: 15000 })

function sql(statement) {
  return execFileSync('docker', ['--context', 'colima', 'exec', '-i', stack, 'psql',
    '-XAtq', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1'],
  { input: statement, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
}

async function account(name) {
  const client = createClient(api, key, { auth: { persistSession: false, autoRefreshToken: false } })
  clients.push(client)
  const email = name + '-' + alpha + '@example.com'
  const password = randomUUID()
  emails.push(email)
  const { data, error } = await client.auth.signUp({ email, password, options: { data: { name } } })
  assert(data?.session, 'Local sign-up failed for ' + name + ' (' + (error?.code ?? 'no session') + ')')
  const profile = await client.from('users').select('id').eq('auth_id', data.user.id).single()
  assert(profile.data?.id && !profile.error, 'Local profile unavailable for ' + name)
  return { name, email, password, authId: data.user.id, profileId: profile.data.id, client }
}

async function until(label, predicate, timeout = 15000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await predicate()) return
    await delay(20)
  }
  throw new Error(label)
}

async function login(page, user) {
  await page.getByLabel('Email').fill(user.email)
  await page.getByLabel('Password').fill(user.password)
  await page.getByRole('button', { name: 'Enter workspace' }).click()
  await map(page).waitFor({ timeout: 20000 })
}

async function open(user) {
  const context = await browser.newContext()
  contexts.push(context)
  await context.route(url => url.origin !== app.origin && url.origin !== api, route => route.abort())
  await context.routeWebSocket(url => url.hostname !== '127.0.0.1' || ![app.port, '54421'].includes(url.port),
    socket => socket.close())
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  await page.goto(app.href)
  await login(page, user)
  return { context, page }
}

async function select(page, workspace) {
  const heading = page.getByRole('heading', { name: workspace })
  if (!await heading.isVisible()) await page.getByRole('button', { name: workspace }).click()
  await heading.waitFor()
  await live(page)
}

async function motion(from, to, user, direction) {
  const target = avatar(to, user)
  const before = await position(target)
  await from.bringToFront()
  const started = performance.now()
  await from.keyboard.down(direction)
  let latency
  try {
    await until('Remote motion did not reach the peer browser', async () => {
      const next = await position(target)
      return next.moving && (next.x !== before.x || next.y !== before.y)
    }, 3000)
    latency = Math.round(performance.now() - started)
  } finally {
    await from.keyboard.up(direction)
  }
  await until('Final stop did not reach the peer browser', async () => !(await position(target)).moving, 3000)
  assert(latency <= 500, 'Movement exceeded 500 ms: ' + latency)
  return latency
}

async function renew(page) {
  const refreshed = await page.evaluate(async ({ api, key }) => {
    const storageKey = 'sb-127-auth-token'
    const prior = JSON.parse(localStorage.getItem(storageKey))
    const response = await fetch(api + '/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      headers: { apikey: key, 'content-type': 'application/json' },
      body: JSON.stringify({ refresh_token: prior.refresh_token }),
    })
    if (!response.ok) return false
    const session = await response.json()
    if (session.access_token === prior.access_token) return false
    session.expires_at ??= Math.floor(Date.now() / 1000) + session.expires_in
    localStorage.setItem(storageKey, JSON.stringify(session))
    const channel = new BroadcastChannel(storageKey)
    channel.postMessage({ event: 'TOKEN_REFRESHED', session })
    channel.close()
    return true
  }, { api, key })
  assert(refreshed, 'Local Auth did not issue a distinct browser JWT')
}

function config(label) {
  return { objects: [{ x: 0.2, y: 0.2, width: 0.15, height: 0.12, type: 'desk', label }] }
}

try {
  const a = await account('Sprint-A')
  const b = await account('Sprint-B')
  const c = await account('Sprint-C')
  sql(`begin;
    insert into public.workspaces (id,name,slug) values ('${alpha}','Sprint Alpha','${alpha}'),('${beta}','Sprint Beta','${beta}');
    insert into public.workspace_members (user_id,workspace_id,role) values
      ('${a.profileId}','${alpha}','admin'), ('${b.profileId}','${alpha}','employee'),
      ('${a.profileId}','${beta}','employee'), ('${c.profileId}','${beta}','admin');
    commit;`)
  const A = await open(a)
  const B = await open(b)
  const C = await open(c)
  await select(A.page, 'Sprint Alpha')
  await select(B.page, 'Sprint Alpha')
  await select(C.page, 'Sprint Beta')
  await avatar(B.page, a).waitFor()
  await avatar(A.page, b).waitFor()
  assert.equal(await avatar(C.page, a).count(), 0)
  assert.equal(await C.page.getByRole('button', { name: 'Sprint Alpha' }).count(), 0)
  const outsider = await c.client.from('offices').select('id').eq('workspace_id', alpha)
  assert.deepEqual(outsider.data, [])
  console.log('PASS three local identities load the expected workspaces with tenant isolation')

  const latencies = [await motion(A.page, B.page, a, 'ArrowUp'), await motion(B.page, A.page, b, 'ArrowDown')]
  console.log('PASS bidirectional movement and stop', latencies.join(' / ') + ' ms')

  const tab = await A.context.newPage()
  tab.setDefaultTimeout(15000)
  await tab.goto(app.href)
  await select(tab, 'Sprint Alpha')
  assert.equal(await avatar(B.page, a).count(), 1)
  const controlled = await position(avatar(B.page, a))
  await tab.bringToFront()
  await tab.keyboard.down('ArrowRight')
  await delay(450)
  await tab.keyboard.up('ArrowRight')
  assert.deepEqual(await position(avatar(B.page, a)), controlled, 'The second tab took ownership')
  await motion(A.page, B.page, a, 'ArrowLeft')
  await tab.close()
  assert.equal(await avatar(B.page, a).count(), 1)
  console.log('PASS second tab cannot displace the controlling tab')

  const office = await a.client.from('offices').select('id, map_version').eq('workspace_id', alpha).single()
  assert(office.data && !office.error)
  const update = (user, mapConfig) => user.client.from('offices').update({ map_config: mapConfig })
    .eq('id', office.data.id).eq('map_version', office.data.map_version).select('map_version').maybeSingle()
  const nonAdmin = await update(b, config('Unauthorized layout'))
  assert.equal(nonAdmin.data, null)
  const unchanged = await a.client.from('offices').select('map_version').eq('id', office.data.id).single()
  assert.equal(unchanged.data?.map_version, office.data.map_version)
  const disconnected = performance.now()
  await A.context.setOffline(true)
  await until('The local channel still reports Live while offline', async () => !await badge(A.page).count(), 45000)
  await until('The remote browser retained disconnected Presence', async () => !await avatar(B.page, a).count(), 45000)
  console.log('PASS disconnected Presence cleared', Math.round(performance.now() - disconnected) + ' ms')
  const saved = await update(a, config('Layout saved during disconnect'))
  assert.equal(saved.data?.map_version, office.data.map_version + 1)
  await A.context.setOffline(false)
  await live(A.page)
  await map(A.page).getByText('Layout saved during disconnect').waitFor()
  await avatar(B.page, a).waitFor()
  assert.equal(await avatar(B.page, a).count(), 1)
  console.log('PASS admin-only layout write and reconnect recovery without duplicate avatars')

  await select(A.page, 'Sprint Beta')
  await avatar(C.page, a).waitFor()
  await avatar(B.page, a).waitFor({ state: 'detached' })
  assert.equal(await avatar(A.page, b).count(), 0)
  assert.equal(await map(A.page).getByText('Layout saved during disconnect').count(), 0)
  await delay(1100)
  await renew(A.page)
  await delay(350)
  assert(await A.page.getByRole('heading', { name: 'Sprint Beta' }).isVisible())
  await live(A.page)
  console.log('PASS workspace switch clears previous layout and roster, then survives browser JWT refresh')

  await select(A.page, 'Sprint Alpha')
  await avatar(A.page, b).waitFor()
  assert.equal(sql(`update public.workspace_members set status = 'removed'
    where workspace_id = '${alpha}' and user_id = '${b.profileId}' returning status;`), 'removed')
  const removed = await b.client.from('offices').select('id').eq('workspace_id', alpha)
  assert.deepEqual(removed.data, [])
  await renew(B.page)
  await map(B.page).waitFor({ state: 'hidden', timeout: 20000 })
  await avatar(A.page, b).waitFor({ state: 'detached', timeout: 20000 })
  console.log('PASS renewed browser JWT clears a revoked member and their Presence')

  await A.page.getByRole('button', { name: 'Sign out' }).click()
  await A.page.getByRole('heading', { name: 'Sign in to your office' }).waitFor()
  await login(A.page, c)
  await select(A.page, 'Sprint Beta')
  assert.equal(await A.page.getByRole('button', { name: 'Sprint Alpha' }).count(), 0)
  assert.equal(await avatar(A.page, a).count(), 0)
  assert.equal(await avatar(A.page, b).count(), 0)
  assert.equal(await map(A.page).getByText('Layout saved during disconnect').count(), 0)
  console.log('PASS browser sign-out and account switch clear prior access and state')
} finally {
  await Promise.allSettled(contexts.map(context => context.close()))
  await browser.close()
  for (const client of clients) {
    await client.removeAllChannels()
    client.realtime.disconnect()
    client.auth.stopAutoRefresh()
  }
  if (emails.length) {
    sql(`begin; delete from public.workspaces where id in ('${alpha}', '${beta}');
      delete from auth.users where email in (${emails.map(email => "'" + email + "'").join(',')}); commit;`)
  }
}
