import assert from 'node:assert/strict'
import test from 'node:test'
import { cameraFocus, officeScene, zoneAt } from '../lib/office/experience.js'
import { moveWithCollision } from '../lib/office/collision.js'

test('the local preset has six walkable areas and a clear meeting doorway', () => {
  const scene = officeScene({})
  assert.equal(scene.zones.length, 6)
  assert.ok(scene.preset)
  assert.equal(zoneAt({ x: .5, y: .48 }, scene.zones), undefined)
  assert.equal(zoneAt({ x: .5, y: .38 }, scene.zones)?.name, 'Meeting room')
  assert.deepEqual(moveWithCollision({ x: .5, y: .48 }, { x: .5, y: .38 }, scene.obstacles), { x: .5, y: .38 })
  const againstWall = moveWithCollision({ x: .4, y: .48 }, { x: .4, y: .38 }, scene.obstacles)
  assert.ok(againstWall.y > .42)
  const againstCounter = moveWithCollision({ x: .42, y: .78 }, { x: .42, y: .69 }, scene.obstacles)
  assert.ok(againstCounter.y > .77)
})

test('persisted geometry is retained and labelled furniture has an interaction margin', () => {
  const rect = { x: .1, y: .2, width: .2, height: .2, type: 'desk', label: 'Support desk' }
  const scene = officeScene({ objects: [rect] })
  assert.deepEqual(scene.obstacles, [rect])
  assert.equal(zoneAt({ x: .07, y: .3 }, scene.zones)?.name, 'Support desk')
  assert.equal(zoneAt({ x: .02, y: .3 }, scene.zones), undefined)
  assert.equal(scene.preset, false)
})

test('camera focus is bounded while leaving the original world point unchanged', () => {
  const position = { x: .04, y: .8 }
  assert.equal(cameraFocus(position.x, 1), .5)
  assert.equal(cameraFocus(position.x, 2), .25)
  assert.equal(cameraFocus(position.y, 2), .75)
  assert.deepEqual(position, { x: .04, y: .8 })
})
