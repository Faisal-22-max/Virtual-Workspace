// Run against a local app with NEXT_PUBLIC_SUPABASE_URL set to VW_FIXTURE_API_URL
// and any synthetic NEXT_PUBLIC_SUPABASE_ANON_KEY. VW_PLAYWRIGHT_MODULE and
// VW_CHROME_PATH can point to an existing local Playwright/Chrome installation.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.VW_PLAYWRIGHT_MODULE ?? 'playwright-core')
const app = new URL(process.env.VW_APP_URL ?? 'http://127.0.0.1:54601')
const api = new URL(process.env.VW_FIXTURE_API_URL ?? 'http://127.0.0.1:54521')
assert.equal(app.hostname, '127.0.0.1')
assert.equal(api.hostname, '127.0.0.1')
const storageKey = 'sb-127-auth-token'
const now = new Date().toISOString()
const authId = randomUUID()
const profile = { id: randomUUID(), name: 'Fixture local user', display_name: null }
const peer = { id: randomUUID(), name: 'Fixture remote user', display_name: null }
const newcomer = { id: randomUUID(), name: 'Fixture new member', display_name: null }
const otherProfile = { id: randomUUID(), name: 'Fixture new account', display_name: null }
const user = { id: authId, email: 'fixture@example.com', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} }

const otherUser = { ...user, id: randomUUID(), email: 'other-fixture@example.com' }
let signedInUser = user

function session(serial, account = user) {
  const expires_in = 3600 + serial
  const expires_at = Math.floor(Date.now() / 1000) + expires_in
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  return {
    user: account, expires_at, expires_in, token_type: 'bearer', refresh_token: 'mock-refresh-token',
    access_token: [encode({ alg: 'HS256', typ: 'JWT' }), encode({ sub: account.id, exp: expires_at, serial }), 'mock'].join('.'),
  }
}

function mapConfig(label) {
  return { objects: [{ x: 0.1, y: 0.1, width: 0.15, height: 0.12, type: 'desk', label }] }
}

const [alpha, beta] = ['Alpha fixture', 'Beta fixture'].map(name => ({
  id: randomUUID(), name, slug: name.toLowerCase().replace(' ', '-'),
}))
const offices = new Map([alpha, beta].map(({ id, name }) => [id, {
  id: randomUUID(), workspace_id: id, map_config: mapConfig(name + ' desk'), map_version: 1, updated_at: now,
}]))
const alphaOffice = offices.get(alpha.id).id
const betaOffice = offices.get(beta.id).id
const smaller = '00000000-0000-4000-8000-000000000001'
const larger = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
const third = '11111111-1111-4111-8111-111111111111'
const initialSession = session(0)
let members = [profile, peer]
let writableRead = true
let failNextRead = false
let pausedRead
let holdTrack = false
const reads = []
const joins = []
const tracks = []
const leaves = []
const violations = []
const authUpdates = []
const browser = await chromium.launch({ executablePath: process.env.VW_CHROME_PATH })
const page = await browser.newPage()
page.setDefaultTimeout(15000)
const map = page.locator('.office-map')
const badge = page.locator('.office-status-connected')
const avatar = name => page.locator('.office-avatar').filter({ hasText: name })

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

async function until(label, predicate, timeout = 12000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await predicate()) return
    await delay(25)
  }
  throw new Error(label)
}

function presence(sessionId, member = peer, workspaceId = beta.id, officeId = betaOffice) {
  return {
    metas: [{
      userId: member.id, workspaceId, officeId, sessionId, joinedAt: now, phx_ref: randomUUID(),
    }],
  }
}

function wire(join, event, payload) {
  join.socket.send(JSON.stringify([join.ref, null, join.topic, event, payload]))
}

function move(join, sessionId, x, sequence, event = 'player_moved', officeId = betaOffice) {
  wire(join, 'broadcast', { event, type: 'broadcast', payload: { officeId, sessionId, x, y: 0.65, direction: 'right', sequence } })
}

async function at(x, moving) {
  const target = avatar(peer.name)
  return await target.count() === 1 && await target.evaluate((element, expected) =>
    parseFloat(element.style.left) === expected.x && element.classList.contains('office-avatar-moving') === expected.moving,
  { x: x * 100, moving })
}

try {
  await page.addInitScript(({ key, value }) => {
    localStorage.setItem(key, JSON.stringify(value))
  }, { key: storageKey, value: initialSession })

  await page.route(url => url.origin !== app.origin && url.origin !== api.origin, route => route.abort())
  await page.routeWebSocket(url => url.hostname !== '127.0.0.1' || ![app.port, api.port].includes(url.port),
    socket => socket.close())
  await page.routeWebSocket(url => url.hostname === api.hostname && url.port === api.port, socket => {
    socket.onMessage(message => {
      if (typeof message !== 'string') return
      const [joinRef, ref, topic, event, payload] = JSON.parse(message)
      const respond = (status = 'ok', response = {}) => {
        if (ref) socket.send(JSON.stringify([joinRef, ref, topic, 'phx_reply', { status, response }]))
      }
      if (event === 'phx_join') {
        const join = { socket, topic, ref: joinRef ?? ref, payload }
        joins.push(join)
        if (payload?.config?.private !== true || !payload?.access_token || !payload?.config?.presence?.key) {
          violations.push('Office channels must join privately with Auth and a Presence key.')
        }
        respond()
      } else if (event === 'presence' && payload?.event === 'track') {
        tracks.push({ topic, payload: payload.payload, respond })
        if (!holdTrack) respond()
      } else {
        if (event === 'phx_leave') leaves.push(topic)
        if (event === 'access_token') authUpdates.push(payload?.access_token)
        respond()
      }
    })
  })

  await page.route(url => url.origin === api.origin, async route => {
    const url = new URL(route.request().url())
    const eq = key => url.searchParams.get(key)?.replace(/^eq\./, '')
    let json
    const currentProfile = signedInUser === user ? profile : otherProfile
    if (url.pathname === '/auth/v1/user') json = signedInUser
    else if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
      assert.equal(route.request().postDataJSON().email, otherUser.email)
      signedInUser = otherUser
      await route.fulfill({ status: 200, json: session(2, otherUser) })
      return
    } else if (url.pathname === '/rest/v1/users') {
      assert.equal(eq('auth_id'), signedInUser.id)
      json = [currentProfile]
    } else if (url.pathname === '/rest/v1/workspace_members') {
      const workspaces = signedInUser === user && writableRead ? [alpha, beta] : [alpha]
      const roster = signedInUser === user
        ? members.filter(member => writableRead || eq('workspace_id') !== beta.id || member.id !== profile.id)
        : [otherProfile]
      json = eq('user_id') && !eq('workspace_id')
        ? workspaces.map(workspace => ({ workspace_id: workspace.id, user_id: currentProfile.id, role: 'admin', status: 'active', workspaces: workspace }))
        : roster.filter(member => !eq('user_id') || member.id === eq('user_id'))
          .map(member => ({ user_id: member.id, profile: member, role: 'admin', status: 'active' }))
    } else if (url.pathname === '/rest/v1/offices') {
      const office = eq('workspace_id') ? offices.get(eq('workspace_id')) : [...offices.values()].find(value => value.id === eq('id'))
      const captured = office && structuredClone(office)
      reads.push(office?.id)
      if (pausedRead && office?.id === pausedRead.officeId) {
        const paused = pausedRead
        pausedRead = null
        paused.seen.resolve()
        await paused.release.promise
      }
      if (office?.id === betaOffice && failNextRead) {
        failNextRead = false
        await route.fulfill({ status: 503, json: { message: 'Fixture transient failure' } }).catch(() => {})
        return
      }
      json = office && (office.id !== betaOffice || writableRead) ? [captured] : []
    } else if (url.pathname === '/auth/v1/logout') {
      await route.fulfill({ status: 204 })
      return
    } else {
      throw new Error('Unexpected fixture path ' + url.pathname)
    }
    if (route.request().headers().accept === 'application/vnd.pgrst.object+json') json = json[0] ?? null
    // A canceled request is an expected outcome when the user changes workspaces.
    await route.fulfill({ status: 200, json }).catch(() => {})
  })

  const redirect = await page.goto(new URL('/test-map', app).href)
  assert.equal(new URL(page.url()).pathname, '/', 'Legacy public prototype did not redirect')
  assert(redirect?.request().redirectedFrom(), 'Expected a server redirect to the office')
  await badge.waitFor()
  await map.getByText('Alpha fixture desk').waitFor()
  assert(!joins.some(join => join.topic.includes('test-map-room')))
  console.log('PASS legacy prototype redirects and office joins privately')

  const stale = { officeId: alphaOffice, seen: deferred(), release: deferred() }
  offices.get(alpha.id).map_config = mapConfig('Alpha delayed layout')
  offices.get(alpha.id).map_version = 2
  pausedRead = stale
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await until('focus did not reread the active office', async () => {
    return await Promise.race([stale.seen.promise.then(() => true), delay(30, false)])
  })
  await page.getByRole('button', { name: /Beta fixture/ }).click()
  await badge.waitFor()
  await map.getByText('Beta fixture desk').waitFor()
  stale.release.resolve()
  await delay(100)
  await until('old workspace did not close its channel', () => leaves.includes('realtime:office:' + alpha.id))
  assert.equal(await map.getByText('Alpha delayed layout').count(), 0)
  assert.equal(await map.getByText('Alpha fixture desk').count(), 0)
  console.log('PASS switching discards in-flight layouts and tears down the old channel')

  const betaJoins = () => joins.filter(join => join.topic === 'realtime:office:' + beta.id)
  const joinCount = betaJoins().length
  const betaReads = reads.filter(id => id === betaOffice).length
  const refreshedSession = session(1)
  await page.evaluate(({ key, value }) => {
    localStorage.setItem(key, JSON.stringify(value))
    const channel = new BroadcastChannel(key)
    channel.postMessage({ event: 'TOKEN_REFRESHED', session: value })
    channel.close()
  }, { key: storageKey, value: refreshedSession })
  await until('The active Realtime socket did not receive the refreshed Auth token',
    () => authUpdates.includes(refreshedSession.access_token))
  assert(await page.getByRole('heading', { name: 'Beta fixture' }).isVisible())
  assert(await badge.isVisible())
  assert.equal(betaJoins().length, joinCount)
  assert.equal(reads.filter(id => id === betaOffice).length, betaReads)
  console.log('PASS TOKEN_REFRESHED preserves the workspace and active channel')

  let betaJoin = betaJoins().at(-1)
  wire(betaJoin, 'presence_state', { [smaller]: presence(larger) })
  move(betaJoin, larger, 0.85, 50)
  assert.equal(await avatar(peer.name).count(), 0)
  wire(betaJoin, 'presence_state', { [larger]: presence(larger) })
  await avatar(peer.name).waitFor()
  move(betaJoin, larger, 0.25, 0)
  await until('a packet sent before valid presence poisoned sequence zero', () => at(0.25, true))
  wire(betaJoin, 'presence_state', { [smaller]: presence(smaller), [larger]: presence(larger) })
  move(betaJoin, smaller, 0.95, 99)
  move(betaJoin, larger, 0.5, 1, 'player_stopped')
  await until('a later tab displaced the active controller', () => at(0.5, false))
  move(betaJoin, larger, 0.75, 1)
  move(betaJoin, larger, 0.75, 0)
  move(betaJoin, larger, 0.75, 100, 'player_moved', alphaOffice)
  await delay(100)
  assert(await at(0.5, false), 'duplicate, stale or wrong-office movement changed the avatar')
  wire(betaJoin, 'presence_state', { [smaller]: presence(smaller) })
  move(betaJoin, smaller, 0.75, 0)
  await until('valid movement did not resume from the elected controller', () => at(0.75, true))
  wire(betaJoin, 'presence_state', {})
  await avatar(peer.name).waitFor({ state: 'detached' })
  console.log('PASS presence keys, stable ownership, packet rejection, failover and cleanup')

  const rosterFixtureJoinCount = betaJoins().length
  members = [profile, peer, newcomer]
  wire(betaJoin, 'presence_state', { [third]: presence(third, newcomer) })
  await avatar(newcomer.name).waitFor()
  assert.equal(betaJoins().length, rosterFixtureJoinCount, 'a roster update reopened the channel')
  console.log('PASS unknown Presence refreshes the active directory without resubscribing')

  holdTrack = true
  failNextRead = true
  offices.get(beta.id).map_version = 2
  offices.get(beta.id).map_config = mapConfig('Beta recovered desk')
  const initialKey = betaJoin.payload.config.presence.key
  const initialTracks = tracks.length
  wire(betaJoin, 'phx_error', {})
  await badge.waitFor({ state: 'hidden' })
  assert.equal(await avatar(newcomer.name).count(), 0)
  await until('rejoin did not retry after transient access error and track', () => tracks.length > initialTracks, 18000)
  assert.equal(await badge.count(), 0, 'connected before Presence track completed')
  holdTrack = false
  tracks.at(-1).respond()
  await badge.waitFor()
  await map.getByText('Beta recovered desk').waitFor()
  betaJoin = betaJoins().at(-1)
  assert.equal(betaJoin.payload.config.presence.key, initialKey, 'rejoin rotated the tab session')
  wire(betaJoin, 'presence_state', { [larger]: presence(larger) })
  await avatar(peer.name).waitFor()
  assert.equal(await avatar(peer.name).count(), 1)
  console.log('PASS rejoin retries transient authorization, waits for tracking, and reloads current layout')

  const recovery = { officeId: betaOffice, seen: deferred(), release: deferred() }
  offices.get(beta.id).map_version = 3
  offices.get(beta.id).map_config = mapConfig('Beta first hinted desk')
  pausedRead = recovery
  wire(betaJoin, 'broadcast', { event: 'office_layout_updated', payload: { officeId: betaOffice, mapVersion: 3 } })
  await until('layout refresh hint did not reread its office', async () => {
    return await Promise.race([recovery.seen.promise.then(() => true), delay(30, false)])
  })
  offices.get(beta.id).map_version = 4
  offices.get(beta.id).map_config = mapConfig('Beta latest hinted desk')
  wire(betaJoin, 'broadcast', { event: 'office_layout_updated', payload: { officeId: betaOffice, mapVersion: 4 } })
  recovery.release.resolve()
  await map.getByText('Beta latest hinted desk').waitFor()
  wire(betaJoin, 'broadcast', { event: 'office_layout_updated', payload: { officeId: alphaOffice, mapVersion: 99 } })
  wire(betaJoin, 'broadcast', { event: 'office_layout_updated', payload: { officeId: betaOffice, mapVersion: 2 } })
  const afterHints = reads.length
  await delay(100)
  assert.equal(reads.length, afterHints, 'Stale or wrong-office layout hint triggered a read')
  console.log('PASS overlapping layout hints recover the newest authorized version')

  writableRead = false
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await badge.waitFor({ state: 'hidden' })
  await map.waitFor({ state: 'hidden' })
  await until('revoked workspace channel did not close', () =>
    leaves.filter(topic => topic === 'realtime:office:' + beta.id).length > 0)
  assert.equal(await avatar(peer.name).count(), 0)
  console.log('PASS denied office access clears the map and closes the private connection')

  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.getByRole('heading', { name: 'Sign in to your office' }).waitFor()
  await page.getByLabel('Email').fill(otherUser.email)
  await page.getByLabel('Password').fill('fixture-password')
  await page.getByRole('button', { name: 'Enter workspace' }).click()
  await badge.waitFor()
  await avatar(otherProfile.name).waitFor()
  assert.equal(await avatar(profile.name).count(), 0)
  assert.equal(await avatar(peer.name).count(), 0)
  assert.equal(await page.getByRole('button', { name: /Beta fixture/ }).count(), 0)
  assert.notEqual(joins.at(-1).payload.config.presence.key, initialKey, 'An account change reused the old Presence session')
  assert.deepEqual(violations, [])
  console.log('PASS browser sign-out and account switching rotate session state')
} finally {
  await browser.close()
}
