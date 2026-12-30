import { readFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { InstancedMesh, Matrix4, Scene, Vector3, type Mesh, type Object3D } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createAvatarView } from './AvatarView'

// 解析实际交付的节点、枢轴和关节；无画布的单测只省略牌背、木纹和脚下阴影贴图。
vi.mock('./textures', () => ({
  cardBackTexture: () => null, guardianFootprint: () => null, woodTexture: () => null, shadowTexture: () => null,
}))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function actors() {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(async function (this: GLTFLoader, url) {
    const data = await readFile(new URL('../../public/models/' + url.split('/').at(-1),import.meta.url))
    return this.parseAsync(Uint8Array.from(data).buffer, '')
  })
  const actors = createAvatarView(new Scene(),async () => {})
  expect(await actors.ready).toBe(true)
  actors.show()
  return actors
}

function geometry(player: Object3D, seat: number) {
  const fan = player.getObjectByName('Fan'+seat)!
  const stack = fan.children.find(p => p instanceof InstancedMesh)!
  const left = fan.getObjectByName('pawLeft')!
  const right = fan.getObjectByName('pawRight')!
  return {fan, stack, left, right}
}

it('牌扇从五张到一张始终居中，双爪合拢，空手放低，切换精细模型保留动作', async () => {
  const view = await actors()
  try {
    for (const quality of [false,true]) {
      view.setHighQuality(quality)
      await vi.waitFor(() => expect(view.detailState().usingDetail).toBe(quality))
      const gaps = [Infinity,Infinity,Infinity]
      for (const count of [27,4,3,2,1,0]) {
        view.setTurn(-1, [27,count,count,count])
        for (let i=0;i<50;i++) view.update(1/60)
        view.getInstances().forEach((player,i) => {
          const {fan,stack,left,right} = geometry(player,i+1)
          expect(stack.count).toBe(Math.min(5,count))
          if (!count) {
            expect(fan.position.y).toBeLessThan(.42)
            return
          }
          expect(fan.position.y).toBeGreaterThan(.51)
          const gap = right.position.x - left.position.x
          expect(gap).toBeLessThan(gaps[i])
          gaps[i] = gap
          let center = 0
          for (let j=0;j<stack.count;j++) {
            const matrix = new Matrix4()
            stack.getMatrixAt(j,matrix)
            center += matrix.elements[12]
          }
          expect(center).toBeCloseTo(0,5)
          expect(left.position.x).toBeCloseTo(-right.position.x,6)
          if(count===1) expect(gap).toBeLessThan(.4)
        })
      }
    }
    view.setTurn(3,[27,2,1,4])
    for (let i=0;i<22;i++) view.update(1/60)
    const before = view.getInstances().map((p,i)=>geometry(p,i+1).left.position.x)
    view.setHighQuality(false)
    expect(view.getInstances().map((p,i)=>geometry(p,i+1).left.position.x)).toEqual(before)
  } finally { view.dispose() }
})

it('鉴赏收牌不改变手数，猫招手和回落时袖口跟随掌根，返回封面恢复持牌', async () => {
  const view = await actors()
  try {
    view.exhibit(3)
    await vi.waitFor(()=>expect(view.detailState().usingDetail).toBe(true))
    view.holdFan(false)
    for (let i=0;i<50;i++) view.update(1/60)
    const cat = view.getInstances()[2]
    const {stack, right} = geometry(cat,3)
    expect(stack.visible).toBe(false)
    expect(stack.count).toBe(5)
    view.holdFan(true)
    for (let i=0;i<50;i++) view.update(1/60)
    expect(stack.visible).toBe(true)
    expect(stack.scale.x).toBe(1)
    view.react()
    let highest = 0, farthest = 0
    const cuff = cat.getObjectByName('ArmR3')!
    for(let i=0;i<68;i++) {
      view.update(1/60)
      const joint = right.localToWorld(new Vector3(.043,-.005,-.132))
      const tip = cuff.localToWorld(new Vector3(-.1,-.227,.583))
      highest = Math.max(highest,right.position.y)
      farthest = Math.max(farthest,tip.distanceTo(joint))
    }
    expect(highest).toBeGreaterThan(.5)
    expect(farthest).toBeLessThan(.105)
    view.holdFan(false)
    view.update(.4)
    view.exhibit(null)
    view.cover(true)
    for (const [i,player] of view.getInstances().entries()) {
      const {stack} = geometry(player,i+1)
      expect(stack.visible).toBe(true)
      expect(stack.count).toBe(5)
    }
  } finally { view.dispose() }
})

it('看牌跟随真实落点，炸弹带动耳、翅、尾，动作衰减并在换画质后接续', async () => {
  const view = await actors(), idle = await actors()
  try {
    const advance = (frames: number) => {
      for (let i=0; i<frames; i++) {
        view.update(1/60)
        idle.update(1/60)
      }
    }
    const measure = (actor: typeof view) => {
      const [rabbit,owl,cat] = actor.getInstances()
      return [
        rabbit.getObjectByName('Head1')!.rotation.y,
        owl.getObjectByName('Head2')!.rotation.y,
        cat.getObjectByName('Head3')!.rotation.y,
        rabbit.getObjectByName('EarL1')!.rotation.x,
        owl.getObjectByName('Head2')!.position.y,
        cat.getObjectByName('Tail3')!.rotation.y,
      ]
    }
    const delta = () => measure(view).map((n,i) => n-measure(idle)[i])
    view.watchPlay(0,5,5)
    advance(9)
    const [, , , ear, upward] = delta()
    expect(ear).toBeLessThan(-.02)
    expect(upward).toBeGreaterThan(.018)
    advance(12)
    expect(Math.abs(delta()[5])).toBeGreaterThan(.014)
    advance(9)
    expect(delta()[0]).toBeLessThan(-.17)
    expect(delta()[2]).toBeGreaterThan(.17)
    const during = measure(view)
    view.setHighQuality(true)
    idle.setHighQuality(true)
    await vi.waitFor(() => expect([view,idle].every(v => v.detailState().usingDetail)).toBe(true))
    measure(view).forEach((n,i) => expect(n).toBeCloseTo(during[i],5))
    advance(90)
    delta().forEach(n => expect(n).toBeCloseTo(0,4))
    view.watchPlay(1,1,0)
    advance(26)
    expect(delta()[0]).toBeCloseTo(0,6)
    expect(delta()[1]).toBeGreaterThan(.13)
    expect(delta()[5]).toBeCloseTo(0,6)
    view.watchPlay(3,1,0)
    advance(26)
    expect(delta()[1]).toBeLessThan(-.13)
  } finally { idle.dispose(); view.dispose() }
})

it('两档模型在每秒 30 帧下能完整闭眼，眼睑和转动的角膜同步', async () => {
  const view = await actors()
  try {
    for (const quality of [false, true]) {
      view.setHighQuality(quality)
      await vi.waitFor(() => expect(view.detailState().usingDetail).toBe(quality))
      const faces = view.getInstances().map((actor,i) => ({
        left: actor.getObjectByName('LidL'+(i+1)) as Mesh,
        right: actor.getObjectByName('LidR'+(i+1)) as Mesh,
        eye: actor.getObjectByName('EyeL'+(i+1))!,
        closed: 0, partial: 0,
      }))
      for (let frame=0;frame<300;frame++) {
        if (frame % 47 === 0) view.watchPlay(0,4,4)
        view.update(1/30)
        for (const face of faces) {
          if (!face.left.visible) continue
          const weights = face.left.morphTargetInfluences!
          expect(weights).toEqual(face.right.morphTargetInfluences)
          expect(weights.reduce((x,y) => x+y, 0)).toBeLessThanOrEqual(1.00001)
          if (weights[3] === 1) {
            face.closed++
            expect(face.eye.rotation.y).toBeCloseTo(0,6)
            expect(face.eye.rotation.x).toBeCloseTo(0,6)
          } else face.partial++
        }
      }
      for (const face of faces) {
        expect(face.closed).toBeGreaterThan(0)
        expect(face.partial).toBeGreaterThan(face.closed)
      }
    }
  } finally { view.dispose() }
})
