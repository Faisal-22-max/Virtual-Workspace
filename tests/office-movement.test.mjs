import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { DEFAULT_AVATAR_SPEED } from '../lib/office/movement.ts'

// Resolve the app's extensionless TypeScript import when running directly in Node.
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier === './coordinates' ? './coordinates.ts' : specifier, context)
  },
})
const { moveWithCollision } = await import('../lib/office/collision.ts')
hook.deregister()

const wall = { x: 0.5, y: 0.2, width: 0.001, height: 0.6 }

test('a long click cannot skip a thin wall', () => {
  assert.deepEqual(moveWithCollision({ x: 0.2, y: 0.5 }, { x: 0.9, y: 0.5 }, [wall]), {
    x: wall.x - 0.018,
    y: 0.5,
  })
})

test('diagonal motion slides along a wall and can clear the corner', () => {
  const contact = moveWithCollision({ x: 0.4, y: 0.4 }, { x: 0.7, y: 0.7 }, [wall])
  assert.deepEqual(contact, { x: wall.x - 0.018, y: 0.7 })
  const pastEdge = moveWithCollision(contact, { x: 0.6, y: 0.9 }, [wall])
  assert.deepEqual(moveWithCollision(pastEdge, { x: 0.6, y: 0.9 }, [wall]), { x: 0.6, y: 0.9 })
})

test('a second contact stops a slide through perpendicular furniture', () => {
  const furniture = { x: 0.2, y: 0.6, width: 0.4, height: 0.2 }
  assert.deepEqual(moveWithCollision({ x: 0.3, y: 0.3 }, { x: 0.8, y: 0.8 }, [wall, furniture]), {
    x: wall.x - 0.018,
    y: furniture.y - 0.018,
  })
})

test('keyboard-sized steps at different frame rates produce the same wall slide', () => {
  for (const fps of [20, 30, 60, 144]) {
    let position = { x: 0.4, y: 0.4 }
    const step = DEFAULT_AVATAR_SPEED / (fps * Math.SQRT2)
    for (let i = 0; i < fps; i++) {
      position = moveWithCollision(position, { x: position.x + step, y: position.y + step }, [wall])
    }
    assert.equal(position.x, wall.x - 0.018)
    assert.ok(Math.abs(position.y - (0.4 + DEFAULT_AVATAR_SPEED / Math.SQRT2)) < 1e-12)
  }
})

test('clear clicks reach the target and movement stops at map bounds', () => {
  const start = { x: 0.2, y: 0.5 }
  assert.deepEqual(moveWithCollision(start, { x: 0.4, y: 0.7 }, [wall]), { x: 0.4, y: 0.7 })
  assert.deepEqual(moveWithCollision(start, { x: -0.2, y: 1.2 }, [wall]), { x: 0, y: 1 })
})
